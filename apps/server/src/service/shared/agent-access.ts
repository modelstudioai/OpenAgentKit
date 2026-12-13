import { Inject, Injectable } from "@nestjs/common";
import { type AgentPermission, KitError } from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "../../config.ts";
import { CatalogAgentsEntity } from "../../entity/tables/catalog-agents.entity.ts";
import { StoreDatabase } from "../../store/database.ts";
import type { AuthStreamBinding } from "../../utils/expiring-auth-stream.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";

export interface SessionAccess {
	permission: AgentPermission;
	history_only?: true;
}

interface AccessSubscription {
	memberId: string;
	entryId: string;
	refresh: () => Promise<void>;
}

/** 按目录条目 ID 解析员工有效权限。组成员关系和授权均以当前数据库为准。 */
@Injectable()
export class AgentAccessService {
	readonly mode;
	private personalEntryId?: string;
	registerPersonalEntry(id: string) {
		this.personalEntryId = id;
	}
	private readonly subscriptions = new Set<AccessSubscription>();

	constructor(
		@Inject(StoreDatabase) private readonly db: StoreDatabase,
		@Inject(KIT_CONFIG) config: Pick<ServerConfig, "agentAccessMode">,
	) {
		this.mode = config.agentAccessMode ?? "enforced";
	}

	sql(entry: "catalog.id" | "entry.id", memberId: string) {
		if (this.mode === "prepare") return { allowed: "1 = 1", permission: "'use'", parameters: {} };
		const matches = (use: boolean) => {
			const tier = use ? "= 'use'" : "IN ('read', 'use')";
			return `(
				EXISTS (SELECT 1 FROM kit_agent_member_grants mg
					WHERE mg.catalog_entry_id = ${entry} AND mg.member_id = :accessMemberId AND mg.permission ${tier})
				OR EXISTS (SELECT 1 FROM kit_group_members gm
					JOIN kit_agent_group_grants gg ON gg.group_id = gm.group_id
					WHERE gg.catalog_entry_id = ${entry} AND gm.member_id = :accessMemberId AND gg.permission ${tier})
			)`;
		};
		const allowed = matches(false);
		return {
			allowed,
			permission: `CASE WHEN ${matches(true)} THEN 'use' WHEN ${allowed} THEN 'read' ELSE NULL END`,
			parameters: { accessMemberId: memberId },
		};
	}

	async sessionAccess(memberId: string, entryId: string | null): Promise<SessionAccess | null> {
		if (this.mode === "prepare" && this.personalEntryId === entryId) return { permission: "use" };
		if (entryId === null) return { permission: "read", history_only: true };
		const scope = this.sql("entry.id", memberId);
		const row = await this.db.read((manager) =>
			manager
				.createQueryBuilder(CatalogAgentsEntity, "entry")
				.select("entry.deleted_at", "deleted_at")
				.addSelect(scope.permission, "permission")
				.where({ id: entryId })
				.setParameters(scope.parameters)
				.getRawOne<{ deleted_at: string | null; permission: AgentPermission | null }>(),
		);
		if (!row && this.mode === "prepare") return { permission: "read", history_only: true };
		if (!row?.permission) return null;
		return row.deleted_at ? { permission: "read", history_only: true } : { permission: row.permission };
	}

	async watch(memberId: string, entryId: string): Promise<AuthStreamBinding> {
		const controller = new AbortController();
		const assertActive = async () => {
			controller.signal.throwIfAborted();
			const current = await this.sessionAccess(memberId, entryId);
			if (!current || current.history_only)
				controller.abort(new KitError("forbidden", "智能体访问权限已变化，请刷新会话"));
			controller.signal.throwIfAborted();
		};
		const subscription: AccessSubscription = {
			memberId,
			entryId,
			refresh: async () => {
				if (controller.signal.aborted) return;
				try {
					await assertActive();
				} catch {
					controller.abort(new KitError("forbidden", "无法确认智能体访问权限，请刷新会话"));
				}
			},
		};
		this.subscriptions.add(subscription);
		const close = () => this.subscriptions.delete(subscription);
		try {
			await assertActive();
			return { signal: controller.signal, assertActive, close };
		} catch (error) {
			close();
			throw error;
		}
	}

	async refreshStreams(filter: { memberIds?: ReadonlySet<string>; entryIds?: ReadonlySet<string> }) {
		await Promise.all(
			Array.from(this.subscriptions)
				.filter(
					({ memberId, entryId }) =>
						(!filter.memberIds || filter.memberIds.has(memberId)) && (!filter.entryIds || filter.entryIds.has(entryId)),
				)
				.map(({ refresh }) => refresh()),
		);
	}
}
