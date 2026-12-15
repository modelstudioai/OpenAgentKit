import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { KitError, type LegacyAdminOwnershipApply, type LegacyAdminOwnershipRequest } from "@openagentkit/sdk/protocol";
import { In, IsNull } from "typeorm";
import type { ServerConfig } from "../../config.ts";
import { KitAdminLegacySubjectsEntity } from "../../entity/tables/kit-admin-legacy-subjects.entity.ts";
import { KitOidcMemberBindingsEntity } from "../../entity/tables/kit-oidc-member-bindings.entity.ts";
import { KitOperationsEntity } from "../../entity/tables/kit-operations.entity.ts";
import { KitResourceDraftDocumentsEntity } from "../../entity/tables/kit-resource-draft-documents.entity.ts";
import { KitResourceDraftsEntity } from "../../entity/tables/kit-resource-drafts.entity.ts";
import { StoreDatabase } from "../../store/database.ts";
import { oidcAdminSubject, oidcSubjectKey } from "../../utils/identity-types.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";
import { accountVersion, adminPrincipal } from "../shared/account-policy.ts";
import { AuditService } from "../shared/audit.ts";
import { ConfirmGate } from "../shared/confirm-gate.ts";
import { OidcAdminAuthorizationService } from "../shared/oidc-admin-authorization.ts";
import { ResourceDraftService } from "./resource-draft/resource-drafts.ts";

const action = "admin.legacyOwnership.apply";
const terminalStatuses = ["succeeded", "failed", "cancelled"];
const changed = () => new KitError("conflict", "迁移范围已变化，请重新计划并核对结果");
const mapped = () => new KitError("conflict", "旧管理主体已映射");

interface MigrationActor {
	subject: string;
	keycloakSub?: string | null;
	memberId?: string;
}

@Injectable()
export class LegacyAdminOwnershipService {
	constructor(
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
		@Inject(StoreDatabase) private readonly db: StoreDatabase,
		@Inject(ConfirmGate) private readonly gate: ConfirmGate,
		@Inject(ResourceDraftService) private readonly drafts: ResourceDraftService,
		@Inject(OidcAdminAuthorizationService) private readonly authorization: OidcAdminAuthorizationService,
		@Inject(AuditService) private readonly audit: AuditService,
	) {}

	private async target(input: LegacyAdminOwnershipRequest, actor: MigrationActor, lock = false) {
		const { keycloak_sub: requestedSub, admin_id } = input;
		if (admin_id && requestedSub) throw new KitError("invalid_request", "管理员 ID 与企业标识只能选择一个");
		const { oidc } = this.config;
		const memberId = admin_id ?? (!requestedSub ? actor.memberId : undefined);
		if (memberId) {
			await accountVersion(this.db, memberId, "admin", undefined, lock);
			const binding = oidc?.legacyDualGroup
				? await this.db.read((manager) =>
						manager.findOneBy(KitOidcMemberBindingsEntity, {
							issuer_key: createHash("sha256").update(oidc.issuer).digest("hex"),
							member_id: memberId,
							type: "admin",
							revoked_at: IsNull(),
						}),
					)
				: null;
			if (oidc?.legacyDualGroup && !admin_id && actor.keycloakSub && actor.keycloakSub !== binding?.subject)
				throw changed();
			return { sub: binding?.subject, subject: await adminPrincipal(this.db, memberId) };
		}
		if (
			!oidc?.legacyDualGroup ||
			oidc.clientType !== "confidential" ||
			!oidc.groups?.admin ||
			!oidc.groups.adminRedirectUri
		)
			throw new KitError("forbidden", "启用管理员企业登录后才可迁移旧主体");
		const sub = requestedSub ?? actor.keycloakSub;
		if (!sub) throw new KitError("forbidden", "迁移到当前账号需要企业管理员会话");
		return { sub, subject: oidcAdminSubject(oidcSubjectKey(oidc.issuer, sub)) };
	}

	private async requireEligibleTarget(sub: string | undefined) {
		if (!sub) return;
		if (!(await this.authorization.verify(sub)))
			throw new KitError("forbidden", "接手账号须在当前 Keycloak Realm 启用且属于管理员组");
	}

	private async snapshot(legacy: string, admin: string, lock = false) {
		const snapshot = await this.db.read(async (manager) => {
			if (await manager.existsBy(KitAdminLegacySubjectsEntity, { legacy_subject: legacy })) throw mapped();
			const draftsQuery = manager
				.createQueryBuilder(KitResourceDraftsEntity, "draft")
				.where("draft.owner IN (:...owners)", { owners: [legacy, admin] })
				.orderBy("draft.draft_id", "ASC");
			const operationsQuery = manager
				.createQueryBuilder(KitOperationsEntity, "operation")
				.where("operation.subject = :legacy", { legacy })
				.orderBy("operation.operation_id", "ASC");
			if (lock && this.db.dialect !== "sqlite") {
				draftsQuery.setLock("pessimistic_write");
				operationsQuery.setLock("pessimistic_write");
			}
			const allDrafts = await draftsQuery.getMany();
			const drafts = allDrafts.filter((draft) => draft.owner === legacy);
			const draftIds = drafts.map((draft) => draft.draft_id!);
			const operations = await operationsQuery.getMany();
			const documents = draftIds.length
				? await manager.find(KitResourceDraftDocumentsEntity, {
						select: { draft_id: true, revision: true, proof_json: true },
						where: { draft_id: In(draftIds) },
						order: { draft_id: "ASC" },
					})
				: [];
			const auditScope = await this.audit.migrationScope(legacy);
			return { allDrafts, drafts, draftIds, operations, documents, ...auditScope };
		});
		const { drafts, operations, documents, auditThrough, auditCount } = snapshot;
		const operationIds = operations.map((operation) => operation.operation_id!);
		const availableOperations = new Set(operationIds);
		const unresolved = drafts.some((draft) => {
			const editable = draft.phase === "editable" && ["draft", "failed"].includes(draft.status);
			const published = draft.phase === "succeeded" && draft.status === "published";
			return (
				draft.cleanup_pending ||
				(!editable && !published) ||
				(draft.operation_id && !availableOperations.has(draft.operation_id))
			);
		});
		if (
			unresolved ||
			documents.some((document) => document.proof_json !== null) ||
			operations.some((operation) => !terminalStatuses.includes(operation.status))
		)
			throw new KitError("conflict", "旧主体仍有发布、清理或待核对的操作，请处理完成后重试");
		const active = snapshot.allDrafts.filter(
			(draft) => draft.phase === "editable" || draft.phase === "executing" || draft.cleanup_pending,
		);
		if (active.length > 1 && drafts.some((draft) => draft.phase === "editable"))
			throw new KitError("conflict", "新旧主体都有活动批次，请先处理目标主体的活动批次");

		const facts = [
			legacy,
			admin,
			drafts.map(({ draft_id, phase, status, operation_id, updated_at, cleanup_key_hash, cleanup_handoff_pending }) => [
				draft_id,
				phase,
				status,
				operation_id,
				updated_at,
				cleanup_key_hash,
				cleanup_handoff_pending,
			]),
			documents.map(({ draft_id, revision }) => [draft_id, revision]),
			operations.map(({ operation_id, status, updated_at }) => [operation_id, status, updated_at]),
			auditThrough,
			auditCount,
		];
		return {
			fingerprint: createHash("sha256").update(JSON.stringify(facts)).digest("hex"),
			editableIds: drafts.filter((draft) => draft.phase === "editable").map((draft) => draft.draft_id!),
			auditThrough,
			view: {
				legacy_subject: legacy,
				admin_subject: admin,
				draft_ids: snapshot.draftIds,
				operation_ids: operationIds,
				audit_count: auditCount,
			},
		};
	}

	async plan(input: LegacyAdminOwnershipRequest, actor: MigrationActor) {
		const { sub, subject: admin } = await this.target(input, actor);
		await this.requireEligibleTarget(sub);
		const { fingerprint, view } = await this.db.transaction(() => this.snapshot(input.legacy_subject, admin));
		const planId = `${fingerprint}-${randomBytes(16).toString("hex")}`;
		const confirmation = await this.gate.issue({ planId, action, subject: actor.subject });
		return {
			...view,
			plan_id: planId,
			confirm_token: confirmation.confirmToken,
			expires_at: confirmation.expiresAt,
			destructive: true,
			diff: [
				{
					resource: input.legacy_subject,
					action: "update" as const,
					destructive: true,
					summary: `将归属转给 ${admin}`,
				},
			],
		};
	}

	private async moveDrafts(
		legacy: string,
		admin: string,
		draftIds: string[],
		editableIds: string[],
		appliedAt: string,
	) {
		const editable = new Set(editableIds);
		const published = draftIds.filter((id) => !editable.has(id));
		await this.db.write(async (manager) => {
			if (editableIds.length) {
				const moved = await manager.update(
					KitResourceDraftsEntity,
					{ draft_id: In(editableIds), owner: legacy, phase: "editable" },
					{ owner: admin, cleanup_key_hash: null, cleanup_handoff_pending: 1, updated_at: appliedAt },
				);
				if (moved.affected !== editableIds.length) throw changed();
			}
			if (published.length) {
				const moved = await manager.update(
					KitResourceDraftsEntity,
					{ draft_id: In(published), owner: legacy, phase: "succeeded", cleanup_pending: 0 },
					{ owner: admin },
				);
				if (moved.affected !== published.length) throw changed();
			}
		});
	}

	private async moveOperations(legacy: string, admin: string, ids: string[]) {
		if (!ids.length) return;
		const moved = await this.db.write((manager) =>
			manager.update(
				KitOperationsEntity,
				{ operation_id: In(ids), subject: legacy, status: In(terminalStatuses) },
				{ subject: admin },
			),
		);
		if (moved.affected !== ids.length) throw changed();
	}

	async apply(input: LegacyAdminOwnershipApply, actor: MigrationActor) {
		const { legacy_subject: legacy, plan_id: planId, confirm_token: token } = input;
		const { sub, subject: admin } = await this.target(input, actor);
		if (!token) throw new KitError("confirmation_required", "缺少确认令牌");
		const preview = await this.snapshot(legacy, admin);
		return this.drafts.withOwnershipHandoff([legacy, admin], preview.view.draft_ids, async () => {
			// 等待批次内的写入退出后再查权限，避免在数据库事务内访问 Keycloak。
			await this.requireEligibleTarget(sub);
			return this.db.transaction(async () => {
				const locked = await this.target(input, actor, true);
				if (locked.subject !== admin || locked.sub !== sub) throw changed();
				const { fingerprint, auditThrough, view, editableIds } = await this.snapshot(legacy, admin, true);
				if (fingerprint !== planId.slice(0, 64) || fingerprint !== preview.fingerprint) throw changed();
				await this.gate.consume({ planId, action, subject: actor.subject, token });
				const appliedAt = new Date().toISOString();
				const inserted = await this.db.insertEntityIfAbsent(
					KitAdminLegacySubjectsEntity,
					{
						legacy_subject: legacy,
						admin_subject: admin,
						audit_through_id: auditThrough,
						applied_at: appliedAt,
						applied_by: actor.subject,
					},
					["legacy_subject"],
				);
				if (!inserted) throw mapped();
				await this.moveDrafts(legacy, admin, view.draft_ids, editableIds, appliedAt);
				await this.moveOperations(legacy, admin, view.operation_ids);
				return view;
			});
		});
	}
}
