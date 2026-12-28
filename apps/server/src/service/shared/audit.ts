import { Inject, Injectable } from "@nestjs/common";
import type { AuditLogsPage, AuditLogsQuery, AuditLogView } from "@openagentkit/sdk/protocol";
import { type EntityManager, IsNull } from "typeorm";
import { KitAdminLegacySubjectsEntity } from "../../entity/tables/kit-admin-legacy-subjects.entity.ts";
import { KitAuditEntity } from "../../entity/tables/kit-audit.entity.ts";
import { StoreDatabase } from "../../store/database.ts";

// 管理端可审计动作：智能体管理、旧目录兼容入口与员工端品牌配置。
const agentActions = [
	"templates.create",
	"templates.update",
	"templates.delete",
	"templates.listing",
	"catalog.create",
	"catalog.update",
	"catalog.delete",
	"catalog.list",
	"catalog.unlist",
	"branding.update",
	"provider_settings.update",
	"provider_settings.reset",
];
const accessActions = ["agent_access.update", "groups.members.update", "members.groups.update", "groups.delete"];
const storedActions = new Set([
	...agentActions,
	...accessActions,
	"members.oidc.bind",
	"members.oidc.unbind",
	"members.oidc.provision",
	"members.register",
	"accounts.initialize",
	"accounts.reset",
	"accounts.enable",
	"accounts.disable",
	"accounts.password",
	"accounts.login",
]);

@Injectable()
export class AuditService {
	constructor(@Inject(StoreDatabase) private readonly db: StoreDatabase) {}

	async append(input: { subject?: string; action: string; target?: string; detail?: unknown }) {
		if (!storedActions.has(input.action)) return;
		await this.db.write((manager) =>
			manager.insert(KitAuditEntity, {
				at: new Date().toISOString(),
				subject: input.subject ?? null,
				action: input.action,
				target: input.target ?? null,
				detail: input.detail === undefined ? null : JSON.stringify(input.detail),
			}),
		);
	}

	async hasLegacyOidcUnbinds() {
		// 旧版删除绑定，解绑审计的 detail 为空。
		return this.db.read((manager) =>
			manager.existsBy(KitAuditEntity, { action: "members.oidc.unbind", detail: IsNull() }),
		);
	}

	async list(options: Partial<AuditLogsQuery> = {}) {
		return (await this.db.read((manager) =>
			manager.find(KitAuditEntity, {
				order: { id: "DESC" },
				take: options.limit ?? 100,
				skip: options.offset ?? 0,
			}),
		)) as AuditLogView[];
	}

	private visibleEntries(manager: EntityManager) {
		return manager
			.createQueryBuilder(KitAuditEntity, "audit")
			.where("audit.action IN (:...actions)", { actions: agentActions });
	}

	async migrationScope(subject: string) {
		const row = await this.db.read((manager) =>
			this.visibleEntries(manager)
				.select("MAX(audit.id)", "through_id")
				.addSelect("COUNT(*)", "total")
				.andWhere("audit.subject = :subject", { subject })
				.getRawOne<{ through_id: number | string | null; total: number | string }>(),
		);
		return { auditThrough: Number(row?.through_id ?? 0), auditCount: Number(row?.total ?? 0) };
	}

	async page(subject: string, options: AuditLogsQuery): Promise<AuditLogsPage> {
		const [rows, total] = await this.db.read((manager) => {
			const legacy = manager
				.createQueryBuilder(KitAdminLegacySubjectsEntity, "legacy")
				.select("1")
				.where("legacy.admin_subject = :subject AND legacy.legacy_subject = audit.subject")
				.andWhere("audit.id <= legacy.audit_through_id");
			return this.visibleEntries(manager)
				.andWhere(`(audit.subject = :subject OR EXISTS (${legacy.getQuery()}))`, { subject })
				.orWhere("audit.action IN (:...accessActions) AND audit.subject = :subject", { accessActions, subject })
				.orderBy("audit.id", "DESC")
				.skip(options.offset)
				.take(options.limit)
				.getManyAndCount();
		});
		return { data: rows as AuditLogView[], total };
	}
}
