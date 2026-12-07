import { Inject, Injectable } from "@nestjs/common";
import {
	type AgentAccessChange,
	type AgentAccessDetails,
	type AgentAccessEntry,
	type AgentAccessPatch,
	type AgentAccessQuery,
	KitError,
} from "@openagentkit/sdk/protocol";
import { In, IsNull } from "typeorm";
import { CatalogAgentsEntity } from "../../../entity/tables/catalog-agents.entity.ts";
import { KitAgentGroupGrantsEntity } from "../../../entity/tables/kit-agent-group-grants.entity.ts";
import { KitAgentMemberGrantsEntity } from "../../../entity/tables/kit-agent-member-grants.entity.ts";
import { KitGroupsEntity } from "../../../entity/tables/kit-groups.entity.ts";
import { KitMembersEntity } from "../../../entity/tables/kit-members.entity.ts";
import { KitTemplateListingsEntity } from "../../../entity/tables/kit-template-listings.entity.ts";
import { KitTemplatesEntity } from "../../../entity/tables/kit-templates.entity.ts";
import { StoreDatabase } from "../../../store/database.ts";
import { likePattern } from "../../../store/sql.ts";
import { AgentAccessService } from "../../shared/agent-access.ts";
import { AuditService } from "../../shared/audit.ts";

function entryView(entry: CatalogAgentsEntity): AgentAccessEntry {
	return {
		catalog_entry_id: entry.id!,
		slug: entry.slug,
		display_name: entry.display_name,
		status: entry.deleted_at ? "deleted" : entry.status === "listed" ? "listed" : "unlisted",
	};
}

/** 员工授权配置。保存版本、主体校验、授权差异及审计使用同一事务。 */
@Injectable()
export class AdminAgentAccessService {
	constructor(
		@Inject(StoreDatabase) private readonly db: StoreDatabase,
		@Inject(AgentAccessService) private readonly access: AgentAccessService,
		@Inject(AuditService) private readonly audit: AuditService,
	) {}

	async list(input: AgentAccessQuery) {
		const [entries, total] = await this.db.read((manager) => {
			const query = manager
				.createQueryBuilder(CatalogAgentsEntity, "entry")
				.where("entry.id IS NOT NULL")
				.andWhere(
					"(LOWER(entry.display_name) LIKE :pattern ESCAPE '!' OR LOWER(entry.slug) LIKE :pattern ESCAPE '!')",
					{
						pattern: likePattern((input.search ?? "").toLowerCase()),
					},
				);
			if (input.unlinked_only === "true") {
				const linked = query
					.subQuery()
					.select("1")
					.from(KitTemplateListingsEntity, "link")
					.innerJoin(KitTemplatesEntity, "t", "t.template_id = link.template_id")
					.where("link.catalog_id = entry.id AND t.deleted_at IS NULL")
					.getQuery();
				query.andWhere(`NOT EXISTS ${linked}`);
			}
			return query
				.orderBy("entry.display_name", "ASC")
				.addOrderBy("entry.id", "ASC")
				.skip(input.offset)
				.take(input.limit)
				.getManyAndCount();
		});
		return { data: entries.map(entryView), total, mode: this.access.mode };
	}

	async details(entryId: string): Promise<AgentAccessDetails> {
		return this.db.read(async (manager) => {
			const entry = await manager.findOneBy(CatalogAgentsEntity, { id: entryId });
			if (!entry) throw new KitError("not_found", "智能体目录条目不存在");
			const member_grants = await manager
				.createQueryBuilder(KitAgentMemberGrantsEntity, "mg")
				.innerJoin(KitMembersEntity, "employee", "employee.member_id = mg.member_id AND employee.type = 'member'")
				.select("mg.member_id", "member_id")
				.addSelect("mg.permission", "permission")
				.addSelect("employee.display_name", "display_name")
				.addSelect("employee.username", "username")
				.where({ catalog_entry_id: entryId })
				.orderBy("employee.display_name", "ASC")
				.addOrderBy("mg.member_id", "ASC")
				.getRawMany<AgentAccessDetails["member_grants"][number]>();
			const group_grants = await manager
				.createQueryBuilder(KitAgentGroupGrantsEntity, "gg")
				.innerJoin(KitGroupsEntity, "g", "g.group_id = gg.group_id")
				.select("gg.group_id", "group_id")
				.addSelect("gg.permission", "permission")
				.addSelect("g.name", "name")
				.where({ catalog_entry_id: entryId })
				.orderBy("g.name", "ASC")
				.addOrderBy("gg.group_id", "ASC")
				.getRawMany<AgentAccessDetails["group_grants"][number]>();
			return { entry: entryView(entry), access_revision: entry.access_revision, member_grants, group_grants };
		});
	}

	async save(entryId: string, input: AgentAccessPatch, subject: string): Promise<AgentAccessDetails> {
		const saved = await this.db.transaction(async () => {
			const current = await this.details(entryId);
			if (current.access_revision !== input.base_revision)
				throw new KitError("conflict", "授权名单已更新，请重新加载后编辑");
			const memberGrants = new Map(current.member_grants.map((item) => [item.member_id, item.permission]));
			const groupGrants = new Map(current.group_grants.map((item) => [item.group_id, item.permission]));
			const changes = input.changes
				.map((change) => {
					const grants = change.principal_type === "member" ? memberGrants : groupGrants;
					return { ...change, previous: grants.get(change.principal_id) ?? null };
				})
				.filter(({ permission, previous }) => permission !== previous);
			if (!changes.length) return current;
			const granting = changes.some(({ permission }) => permission !== null);
			if (granting && current.entry.status === "deleted") throw new KitError("conflict", "已删除的条目只允许撤销授权");
			const employees = changes
				.filter(({ principal_type, permission }) => principal_type === "member" && permission !== null)
				.map(({ principal_id }) => principal_id);
			const groups = changes
				.filter(({ principal_type }) => principal_type === "group")
				.map(({ principal_id }) => principal_id)
				.sort();
			await this.advanceRevisions(entryId, input.base_revision, granting, employees, groups);
			for (const change of changes) await this.applyChange(entryId, change);
			await this.audit.append({ subject, action: "agent_access.update", target: entryId, detail: { changes } });
			return this.details(entryId);
		});
		await this.access.refreshStreams({ entryIds: new Set([entryId]) });
		return saved;
	}

	private async advanceRevisions(
		entryId: string,
		revision: number,
		granting: boolean,
		employees: string[],
		groups: string[],
	) {
		await this.db.write(async (manager) => {
			if (
				employees.length &&
				(await manager.countBy(KitMembersEntity, {
					member_id: In(employees),
					type: "member",
				})) !== employees.length
			)
				throw new KitError("not_found", "员工账号不存在");

			// 组删除计划也绑定组版本。两条写入路径都先占用组版本，再更新条目版本。
			for (const groupId of groups) {
				const result = await manager.increment(KitGroupsEntity, { group_id: groupId }, "revision", 1);
				if (!result.affected) throw new KitError("not_found", "用户组不存在");
			}
			const updated = await manager.increment(
				CatalogAgentsEntity,
				{ id: entryId, access_revision: revision, ...(granting ? { deleted_at: IsNull() } : {}) },
				"access_revision",
				1,
			);
			if (!updated.affected) throw new KitError("conflict", "授权名单或目录状态已变化，请重新加载后编辑");
		});
	}

	private async applyChange(entryId: string, change: AgentAccessChange) {
		const { principal_type, principal_id, permission } = change;
		await this.db.write(async (manager) => {
			if (principal_type === "member") {
				const key = { catalog_entry_id: entryId, member_id: principal_id };
				if (permission === null) await manager.delete(KitAgentMemberGrantsEntity, key);
				else
					await manager.upsert(KitAgentMemberGrantsEntity, { ...key, permission }, ["catalog_entry_id", "member_id"]);
			} else {
				const key = { catalog_entry_id: entryId, group_id: principal_id };
				if (permission === null) await manager.delete(KitAgentGroupGrantsEntity, key);
				else await manager.upsert(KitAgentGroupGrantsEntity, { ...key, permission }, ["catalog_entry_id", "group_id"]);
			}
		});
	}
}
