import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { type AgentPermission, type CatalogAgentView, KitError } from "@openagentkit/sdk/protocol";
import { IsNull, Not } from "typeorm";
import { CatalogAgentsEntity } from "../../entity/tables/catalog-agents.entity.ts";
import { KitTemplateListingsEntity } from "../../entity/tables/kit-template-listings.entity.ts";
import { StoreDatabase } from "../../store/database.ts";
import { AgentAccessService } from "./agent-access.ts";

export interface CatalogRow {
	id: string;
	slug: string;
	display_name: string;
	description: string | null;
	icon: string | null;
	opening_remarks: string | null;
	suggested_prompts: string;
	capabilities: string;
	theme: string | null;
	remote_agent_id: string;
	remote_agent_version: number | null;
	agent_version: number | null;
	remote_environment_id: string | null;
	files_json: string;
	memory_stores_json: string;
	vault_ids_json: string;
	visibility: string;
	ordering: number;
	category: string;
	featured: number;
	status: string;
	created_at: string;
	updated_at: string;
	deleted_at: string | null;
}

/**
 * 上架条目的可写入参：slug 是身份（创建后不改），status 只经 plan → 确认，
 * 其余展示字段全部可选（创建时给默认值，更新时只改传进来的）。
 */
export type CatalogEntryInput = {
	slug: string;
	display_name: string;
	remote_agent_id: string;
} & Partial<
	Omit<
		CatalogAgentView,
		"id" | "slug" | "status" | "created_at" | "updated_at" | "display_name" | "remote_agent_id" | "deleted"
	>
>;

/** 去掉 undefined 键：避免 `{...current, ...patch}` 把已有值抹成 undefined。 */
function definedOnly<T extends object>(input: T): Partial<T> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(input)) if (value !== undefined) out[key] = value;
	return out as Partial<T>;
}

/** 历史版本快照与显式运行绑定分别保存；数据库的 null 在读取时归一为未设置。 */
function agentVersionFields(input: { remote_agent_version?: number | null; agent_version?: number | null }) {
	return {
		...(input.remote_agent_version != null ? { remote_agent_version: input.remote_agent_version } : {}),
		...(input.agent_version != null ? { agent_version: input.agent_version } : {}),
	};
}

/** 新条目的默认值：未上架、public、排序 100、能力全开（体验页按 capabilities 决定显示什么）。 */
function newEntry(input: CatalogEntryInput): CatalogAgentView {
	const now = new Date().toISOString();
	return {
		id: `cat_${Math.random().toString(36).slice(2, 10)}`,
		slug: input.slug,
		display_name: input.display_name,
		remote_agent_id: input.remote_agent_id,
		remote_environment_id: input.remote_environment_id ?? null,
		files: input.files ?? [],
		memory_stores: input.memory_stores ?? [],
		vault_ids: input.vault_ids ?? [],
		...(input.description ? { description: input.description } : {}),
		...(input.icon ? { icon: input.icon } : {}),
		...(input.opening_remarks ? { opening_remarks: input.opening_remarks } : {}),
		suggested_prompts: input.suggested_prompts ?? [],
		capabilities: input.capabilities ?? {
			streaming: true,
			fileUpload: true,
			artifacts: true,
			threads: true,
			reasoning: true,
		},
		...(input.theme ? { theme: input.theme } : {}),
		...agentVersionFields(input),
		visibility: input.visibility ?? "public",
		ordering: input.ordering ?? 100,
		category: input.category ?? "general",
		featured: input.featured ?? false,
		status: "unlisted",
		created_at: now,
		updated_at: now,
	};
}

function toView(row: CatalogRow): CatalogAgentView {
	return {
		id: row.id,
		slug: row.slug,
		display_name: row.display_name,
		...(row.description ? { description: row.description } : {}),
		...(row.icon ? { icon: row.icon } : {}),
		...(row.opening_remarks ? { opening_remarks: row.opening_remarks } : {}),
		suggested_prompts: JSON.parse(row.suggested_prompts) as string[],
		capabilities: JSON.parse(row.capabilities) as CatalogAgentView["capabilities"],
		...(row.theme ? { theme: JSON.parse(row.theme) } : {}),
		remote_agent_id: row.remote_agent_id,
		remote_environment_id: row.remote_environment_id,
		files: JSON.parse(row.files_json) as CatalogAgentView["files"],
		memory_stores: JSON.parse(row.memory_stores_json) as CatalogAgentView["memory_stores"],
		vault_ids: JSON.parse(row.vault_ids_json) as CatalogAgentView["vault_ids"],
		...agentVersionFields(row),
		visibility: row.visibility as CatalogAgentView["visibility"],
		ordering: row.ordering,
		category: row.category as CatalogAgentView["category"],
		featured: row.featured === 1,
		status: row.status as CatalogAgentView["status"],
		created_at: row.created_at,
		updated_at: row.updated_at,
		...(row.deleted_at ? { deleted: true } : {}),
	};
}

function writableFields(view: CatalogAgentView) {
	return {
		slug: view.slug,
		display_name: view.display_name,
		description: view.description ?? null,
		icon: view.icon ?? null,
		opening_remarks: view.opening_remarks ?? null,
		suggested_prompts: JSON.stringify(view.suggested_prompts ?? []),
		capabilities: JSON.stringify(view.capabilities),
		theme: view.theme ? JSON.stringify(view.theme) : null,
		remote_agent_id: view.remote_agent_id,
		remote_agent_version: view.remote_agent_version ?? null,
		agent_version: view.agent_version ?? null,
		remote_environment_id: view.remote_environment_id ?? null,
		files_json: JSON.stringify(view.files ?? []),
		memory_stores_json: JSON.stringify(view.memory_stores ?? []),
		vault_ids_json: JSON.stringify(view.vault_ids ?? []),
		visibility: view.visibility,
		ordering: view.ordering,
		category: view.category,
		featured: view.featured ? 1 : 0,
		status: view.status,
		updated_at: view.updated_at,
	};
}

@Injectable()
export class CatalogService {
	private personalAgent?: CatalogAgentView;
	constructor(
		@Inject(StoreDatabase) private readonly db: StoreDatabase,
		@Inject(AgentAccessService) private readonly access: AgentAccessService,
	) {}

	async usePersonalAgent(remoteAgentId: string): Promise<string> {
		const existing = (await this.listed()).find((entry) => entry.remote_agent_id === remoteAgentId);
		if (existing) return existing.slug;
		const base = `personal-${createHash("sha256").update(remoteAgentId).digest("hex").slice(0, 16)}`;
		let slug = base;
		for (let suffix = 2; await this.getBySlug(slug); suffix++) slug = `${base}-${suffix}`;
		this.personalAgent = {
			...newEntry({ slug, display_name: "个人助手", remote_agent_id: remoteAgentId }),
			id: slug,
			status: "listed",
		};
		this.access.registerPersonalEntry(slug);
		return slug;
	}

	async list(): Promise<CatalogAgentView[]> {
		const rows = await this.db.read((manager) =>
			manager.find(CatalogAgentsEntity, {
				where: { deleted_at: IsNull() },
				order: { ordering: "ASC", created_at: "ASC" },
			}),
		);
		return (rows as CatalogRow[]).map(toView);
	}

	async listed(): Promise<CatalogAgentView[]> {
		const rows = await this.db.read((manager) =>
			manager.find(CatalogAgentsEntity, {
				where: { status: "listed", deleted_at: IsNull() },
				order: { ordering: "ASC", created_at: "ASC" },
			}),
		);
		return (rows as CatalogRow[]).map(toView);
	}

	async publishedForMember(memberId: string, slug?: string) {
		const scope = this.access.sql("catalog.id", memberId);
		const { entities, raw } = await this.db.read((manager) => {
			const query = manager
				.createQueryBuilder(CatalogAgentsEntity, "catalog")
				.where({ status: "listed", deleted_at: IsNull() })
				.andWhere(scope.allowed, scope.parameters)
				.addSelect(scope.permission, "permission")
				.orderBy("catalog.ordering", "ASC")
				.addOrderBy("catalog.created_at", "ASC");
			if (slug !== undefined) query.andWhere({ slug });
			return query.getRawAndEntities<{ permission: AgentPermission }>();
		});
		const entries = entities.map((row, index) => ({
			...toView(row as CatalogRow),
			permission: raw[index]!.permission,
		}));
		if (this.personalAgent && (!slug || this.personalAgent.slug === slug))
			entries.unshift({ ...this.personalAgent, permission: "use" });
		return entries;
	}
	async get(id: string): Promise<CatalogAgentView | null> {
		if (this.personalAgent?.id === id) return this.personalAgent;
		const row = await this.db.read((manager) => manager.findOneBy(CatalogAgentsEntity, { id }));
		return row ? toView(row as CatalogRow) : null;
	}
	async getBySlug(slug: string): Promise<CatalogAgentView | null> {
		if (this.personalAgent?.slug === slug) return this.personalAgent;
		const row = await this.db.read((manager) =>
			manager
				.createQueryBuilder(CatalogAgentsEntity, "catalog")
				.where({ slug })
				.orderBy("CASE WHEN catalog.deleted_at IS NULL THEN 0 ELSE 1 END", "ASC")
				.addOrderBy("catalog.updated_at", "DESC")
				.limit(1)
				.getOne(),
		);
		return row ? toView(row as CatalogRow) : null;
	}
	async insert(view: CatalogAgentView) {
		const row = {
			id: view.id,
			...writableFields(view),
			created_at: view.created_at,
			listed_at: view.status === "listed" ? new Date().toISOString() : null,
		};
		await this.db.transaction(async () => {
			const owner = await this.getBySlug(view.slug);
			if (owner && !owner.deleted) throw new KitError("conflict", "ID 已存在，请使用其他 ID");
			if (
				await this.db.read((manager) =>
					manager.existsBy(CatalogAgentsEntity, { display_name: view.display_name, deleted_at: IsNull() }),
				)
			)
				throw new KitError("conflict", "展示名已存在，请使用其他展示名");
			const inserted = await this.db.insertEntityIfAbsent(CatalogAgentsEntity, row);
			if (!inserted) throw new KitError("conflict", "ID 已存在，请使用其他 ID");
		});
	}

	async update(id: string, patch: Partial<CatalogAgentView>) {
		return this.db.transaction(async () => {
			const current = await this.get(id);
			if (!current || current.deleted) return null;
			const next: CatalogAgentView = { ...current, ...patch, id, updated_at: new Date().toISOString() };
			if (
				current.display_name !== next.display_name &&
				(await this.db.read((manager) =>
					manager.existsBy(CatalogAgentsEntity, { display_name: next.display_name, id: Not(id), deleted_at: IsNull() }),
				))
			) {
				throw new KitError("conflict", "展示名已存在，请使用其他展示名");
			}
			const listedAt = current.status !== "listed" && next.status === "listed" ? next.updated_at : null;
			const row = writableFields(next);
			const updated = await this.db.write((manager) =>
				manager.update(
					CatalogAgentsEntity,
					{ id, deleted_at: IsNull() },
					{ ...row, ...(listedAt ? { listed_at: listedAt } : {}) },
				),
			);
			return updated.affected ? next : null;
		});
	}

	async all(): Promise<CatalogAgentView[]> {
		return await this.list();
	}

	/** 仅创建新条目；数据库写入原子拒绝重复 ID 或展示名，不覆盖已有条目。 */
	async create(input: CatalogEntryInput): Promise<CatalogAgentView> {
		const view = newEntry(input);
		await this.insert(view);
		return view;
	}

	/**
	 * 创建条目，或按 slug 更新已存在条目的展示信息。
	 * **status 不在这里改**：上/下架必须走 plan → 确认令牌（AGENTS.md 红线）。
	 */
	async upsert(input: CatalogEntryInput) {
		return this.db.transaction(async () => {
			const { slug, ...display } = input;
			const existing = await this.getBySlug(slug);
			if (existing && !existing.deleted)
				return (await this.update(existing.id, definedOnly(display))) as CatalogAgentView;
			return this.create(input);
		});
	}

	/** 按 slug 改展示信息（PUT /api/admin/agents/:slug）；不存在返回 null。 */
	async updateBySlug(slug: string, patch: Partial<Omit<CatalogEntryInput, "slug">>): Promise<CatalogAgentView | null> {
		const existing = await this.getBySlug(slug);
		if (!existing) return null;
		return await this.update(existing.id, definedOnly(patch));
	}

	async setStatus(slug: string, status: "listed" | "unlisted") {
		const existing = await this.getBySlug(slug);
		if (!existing) return null;
		return await this.update(existing.id, { status });
	}

	async markDeleted(id: string): Promise<boolean> {
		const now = new Date().toISOString();
		const result = await this.db.write((manager) =>
			manager.update(CatalogAgentsEntity, { id, deleted_at: IsNull() }, { deleted_at: now, updated_at: now }),
		);
		return Boolean(result.affected);
	}

	async markDeletedAndDetachListing(id: string): Promise<boolean> {
		return this.db.transaction(async () => {
			if (!(await this.markDeleted(id))) return false;
			await this.db.write((manager) => manager.delete(KitTemplateListingsEntity, { catalog_id: id }));
			return true;
		});
	}
}
