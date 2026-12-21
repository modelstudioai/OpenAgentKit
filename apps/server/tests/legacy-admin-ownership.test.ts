import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { In } from "typeorm";
import { expect, it, vi } from "vitest";
import { KitAdminLegacySubjectsEntity } from "../src/entity/tables/kit-admin-legacy-subjects.entity.ts";
import { KitAuditEntity } from "../src/entity/tables/kit-audit.entity.ts";
import { KitOperationsEntity } from "../src/entity/tables/kit-operations.entity.ts";
import { KitResourceDraftDocumentsEntity } from "../src/entity/tables/kit-resource-draft-documents.entity.ts";
import { KitResourceDraftsEntity } from "../src/entity/tables/kit-resource-drafts.entity.ts";
import { OidcAdminAuthorizationService } from "../src/service/shared/oidc-admin-authorization.ts";
import { openDatabaseConnection } from "../src/store/connect.ts";
import { oidcAdminSubject, oidcSubjectKey } from "../src/utils/identity-types.ts";
import { testConfig } from "./helpers/config.ts";
import { createKitServices } from "./helpers/services.ts";

for (const [dialect, url] of [
	["sqlite", undefined],
	["mysql", process.env.KIT_TEST_MYSQL_URL],
	["postgres", process.env.KIT_TEST_POSTGRES_URL],
] as const) {
	it.skipIf(dialect !== "sqlite" && !url)(`${dialect} 明确确认旧主体迁移，保留草稿、Operation 和审计归因`, async () => {
		const directory = mkdtempSync(join(tmpdir(), "kit-admin-ownership-"));
		const config = testConfig({
			KIT_GATEWAY: "mock",
			KIT_DATA_DIR: directory,
			KIT_DB_DRIVER: dialect,
			KIT_DATABASE_URL: url,
			KIT_OIDC_CLIENT_TYPE: "confidential",
			KIT_OIDC_CLIENT_SECRET: randomUUID(),
			KIT_OIDC_REDIRECT_URIS: "https://web.example.test/",
			KIT_OIDC_ADMIN_REDIRECT_URI: "https://console.example.test/",
			KIT_OIDC_ADMIN_GROUP: "/kit-admins",
			KIT_OIDC_USER_GROUP: "/kit-users",
		});
		const { oidc } = config;
		if (!oidc) throw new Error("fixture missing Keycloak configuration");
		oidc.legacyDualGroup = true;
		const db = await openDatabaseConnection(config);
		const {
			audit,
			resourceDrafts: drafts,
			legacyAdminOwnership: ownership,
			operations,
		} = createKitServices(config, db);
		const legacy = `admin:admin:${randomBytes(4).toString("hex")}`;
		const input = { legacy_subject: legacy };
		const keycloakSub = randomUUID();
		const subject = oidcAdminSubject(oidcSubjectKey(oidc.issuer, keycloakSub));
		const actor = { subject, keycloakSub };
		const bearer = { subject: legacy };
		const otherSub = randomUUID();
		const otherSso = { subject: oidcAdminSubject(oidcSubjectKey(oidc.issuer, otherSub)), keycloakSub: otherSub };
		const oldKey = randomUUID();
		const op = randomUUID();
		const verify = vi
			.spyOn(OidcAdminAuthorizationService.prototype, "verify")
			.mockResolvedValue(new Date(Date.now() + 60_000).toISOString());
		try {
			await expect(ownership.plan(input, bearer)).rejects.toMatchObject({ code: "forbidden" });
			const draft = await drafts.create(legacy, oldKey);
			const document = await db.read((manager) =>
				manager.findOneByOrFail(KitResourceDraftDocumentsEntity, { draft_id: draft.draft_id }),
			);
			await operations.create({ operationId: op, kind: "resourceDraft.publish", subject: legacy });
			await expect(ownership.plan(input, actor)).rejects.toMatchObject({ code: "conflict" });
			await operations.update(op, { status: "succeeded", logLine: "published", result: { resource: "fixture" } });
			const current = await drafts.create(subject);
			await expect(ownership.plan(input, actor)).rejects.toMatchObject({ code: "conflict" });
			await drafts.discard(current.draft_id, subject);

			await audit.append({ subject: legacy, action: "members.oidc.unbind", target: "hidden-before-plan" });
			await expect(ownership.plan(input, actor)).resolves.toMatchObject({ audit_count: 0 });
			await audit.append({ subject: legacy, action: "branding.update", target: "before-plan" });
			const stale = await ownership.plan(input, actor);
			expect(stale.audit_count).toBe(1);
			await audit.append({ subject: legacy, action: "branding.update", target: "after-plan" });
			await expect(ownership.apply({ ...input, ...stale }, actor)).rejects.toMatchObject({ code: "conflict" });
			const explicit = { ...input, keycloak_sub: keycloakSub };
			await expect(ownership.plan(explicit, bearer)).resolves.toMatchObject({ admin_subject: subject });
			const plan = await ownership.plan(input, actor);
			expect(plan).toMatchObject({
				admin_subject: subject,
				draft_ids: [draft.draft_id],
				operation_ids: [op],
				audit_count: 2,
			});
			await expect(ownership.apply({ ...input, plan_id: plan.plan_id }, actor)).rejects.toMatchObject({
				code: "confirmation_required",
			});
			await expect(ownership.apply({ ...input, ...plan }, otherSso)).rejects.toMatchObject({ code: "conflict" });
			await expect(ownership.apply({ ...input, ...plan }, bearer)).rejects.toMatchObject({ code: "forbidden" });
			await expect(ownership.apply({ ...explicit, ...plan }, bearer)).rejects.toMatchObject({
				code: "confirmation_required",
			});
			await audit.append({ subject: legacy, action: "members.oidc.bind", target: "hidden-after-plan" });
			const applied = await Promise.allSettled([
				ownership.apply({ ...input, ...plan }, actor),
				ownership.apply({ ...input, ...plan }, actor),
			]);
			expect(applied.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
			await expect(ownership.plan(input, actor)).rejects.toMatchObject({ code: "conflict" });

			await expect(drafts.get(draft.draft_id, legacy)).rejects.toMatchObject({ code: "not_found" });
			await expect(drafts.canReadOperation(op, legacy)).resolves.toBe(false);
			await expect(drafts.canReadOperation(op, subject)).resolves.toBe(true);
			await expect(operations.get(op)).resolves.toMatchObject({ result: { resource: "fixture" }, log: ["published"] });
			await expect(drafts.active(subject, randomUUID())).resolves.toMatchObject({
				draft_id: draft.draft_id,
				cleanup_handoff_pending: true,
			});
			await expect(drafts.discard(draft.draft_id, subject)).rejects.toMatchObject({ code: "conflict" });
			await expect(drafts.create(subject)).rejects.toMatchObject({ code: "invalid_request" });
			await expect(drafts.resourcesFor(draft.draft_id, subject, "POST", "/plan")).rejects.toMatchObject({
				code: "conflict",
			});
			const newKey = randomUUID();
			const claimed = await drafts.create(subject, newKey);
			expect(claimed).toMatchObject({ draft_id: draft.draft_id });
			expect(claimed.cleanup_handoff_pending).toBeUndefined();
			await expect(drafts.create(subject, oldKey)).rejects.toMatchObject({ code: "conflict" });
			await expect(
				db.read((manager) => manager.findOneByOrFail(KitResourceDraftDocumentsEntity, { draft_id: draft.draft_id })),
			).resolves.toEqual(document);
			await expect(drafts.discard(draft.draft_id, subject, newKey)).resolves.toEqual({ discarded: true });
			await audit.append({ subject: legacy, action: "branding.update", target: "after-apply" });
			await expect(audit.page(subject, { limit: 10, offset: 0 })).resolves.toMatchObject({
				total: plan.audit_count,
				data: [
					{ target: "after-plan", subject: legacy },
					{ target: "before-plan", subject: legacy },
				],
			});
		} finally {
			verify.mockRestore();
			await db.write(async (manager) => {
				await manager.delete(KitAdminLegacySubjectsEntity, { legacy_subject: legacy });
				await manager.delete(KitAuditEntity, { subject: In([legacy, subject]) });
				await manager.delete(KitOperationsEntity, { operation_id: op });
				await manager.delete(KitResourceDraftsEntity, { owner: In([legacy, subject]) });
			});
			await db.close();
			rmSync(directory, { recursive: true, force: true });
		}
	});
}
