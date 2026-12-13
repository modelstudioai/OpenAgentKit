import { Inject, Injectable } from "@nestjs/common";
import {
	type ApplyRequest,
	KitError,
	type ResourceDraftView,
	type WorkstationDraft,
	type WorkstationDraftInput,
} from "@openagentkit/sdk/protocol";
import { KitTemplatesEntity } from "../../entity/tables/kit-templates.entity.ts";
import { KitWorkstationDraftsEntity } from "../../entity/tables/kit-workstation-drafts.entity.ts";
import type { ProviderGateway } from "../../gateway/types.ts";
import { StoreDatabase } from "../../store/database.ts";
import { KIT_PROVIDER_GATEWAY } from "../../utils/injection-tokens.ts";
import { WORKSTATION_OWNER } from "../../utils/workstation-access.ts";
import { TemplateListingService } from "../admin/catalog/template-listing.ts";
import { TemplateService } from "../admin/catalog/templates.ts";
import { ResourceDraftService } from "../admin/resource-draft/resource-drafts.ts";

@Injectable()
export class WorkstationAgentsService {
	constructor(
		@Inject(StoreDatabase) private readonly db: StoreDatabase,
		@Inject(ResourceDraftService) private readonly drafts: ResourceDraftService,
		@Inject(TemplateService) private readonly templates: TemplateService,
		@Inject(TemplateListingService) private readonly listing: TemplateListingService,
		@Inject(KIT_PROVIDER_GATEWAY) private readonly gateway: ProviderGateway,
	) {}

	async environments() {
		return (await this.gateway.listRemoteEnvironments()).map(({ environment_id, name }) => ({
			environment_id,
			name: name || environment_id,
		}));
	}

	async list() {
		const [records, active] = await Promise.all([
			this.db.read((manager) => manager.find(KitWorkstationDraftsEntity)),
			this.drafts.active(WORKSTATION_OWNER),
		]);
		const ids = new Set(records.map((record) => record.draft_id));
		if (active) ids.add(active.draft_id);
		const drafts = await Promise.all([...ids].map((id) => this.get(id)));
		return drafts
			.filter((draft) => !draft.catalog_slug || draft.cleanup_pending)
			.sort((left, right) => right.created_at.localeCompare(left.created_at));
	}

	async create() {
		return this.view(await this.drafts.create(WORKSTATION_OWNER));
	}

	async get(id: string) {
		return this.view(await this.drafts.get(id, WORKSTATION_OWNER));
	}

	async save(id: string, input: WorkstationDraftInput) {
		const { remote_environment_id, ...agent } = input;
		if (
			remote_environment_id &&
			!(await this.environments()).some((entry) => entry.environment_id === remote_environment_id)
		) {
			throw new KitError("invalid_request", "所选运行环境不存在");
		}
		await this.db.transaction(async () => {
			if (await this.db.read((manager) => manager.existsBy(KitTemplatesEntity, { name: input.name }))) {
				throw new KitError("conflict", "已有同名智能体，请修改名称");
			}
			const resources = await this.resources(id, "PUT");
			const current = (await resources.overview(id)).agents[0];
			if (current) {
				await resources.declarationPut(
					id,
					"agent",
					current.id,
					{
						base_revision: agent.base_revision,
						declaration: { name: agent.name, model: agent.model, instructions: agent.instructions ?? "" },
					},
					WORKSTATION_OWNER,
				);
			} else {
				await resources.createAgent(id, agent, WORKSTATION_OWNER);
			}
			await this.db.write(async (manager) => {
				const data = { name: input.name, remote_environment_id: remote_environment_id ?? null };
				if (await manager.existsBy(KitWorkstationDraftsEntity, { draft_id: id })) {
					await manager.update(KitWorkstationDraftsEntity, id, data);
				} else {
					await manager.insert(KitWorkstationDraftsEntity, { draft_id: id, template_id: null, ...data });
				}
			});
		});
		return this.get(id);
	}

	async plan(id: string) {
		await this.requireSaved(id);
		return (await this.resources(id, "POST")).plan(id, WORKSTATION_OWNER);
	}

	async publish(id: string, input: ApplyRequest) {
		return (await this.resources(id, "POST")).execute(id, input, WORKSTATION_OWNER);
	}

	async operation(id: string) {
		const result = await this.drafts.getOperation(id);
		if (result?.kind !== "resourceDraft.publish" || !(await this.drafts.canReadOperation(id, WORKSTATION_OWNER))) {
			throw new KitError("not_found", "发布操作不存在");
		}
		return result;
	}

	async finalize(id: string) {
		return this.view(await this.drafts.finalize(id, WORKSTATION_OWNER));
	}

	async planListing(id: string) {
		const record = await this.ensureTemplate(id);
		return this.listing.planListing(record.templateId, { display_name: record.name }, WORKSTATION_OWNER);
	}

	async listAgent(id: string, input: ApplyRequest) {
		const record = await this.requireSaved(id);
		if (!record.template_id) throw new KitError("confirmation_required", "请先准备上架计划");
		return this.listing.listing(record.template_id, { ...input, display_name: record.name }, WORKSTATION_OWNER);
	}

	private async resources(id: string, method: string) {
		const resources = await this.drafts.resourcesFor(id, WORKSTATION_OWNER, method, "");
		if ("published" in resources) throw new KitError("conflict", "该智能体的资源已经发布");
		return resources;
	}

	private record(id: string) {
		return this.db.read((manager) => manager.findOneBy(KitWorkstationDraftsEntity, { draft_id: id }));
	}

	private async requireSaved(id: string) {
		await this.drafts.get(id, WORKSTATION_OWNER);
		const record = await this.record(id);
		if (!record) throw new KitError("conflict", "请先保存智能体草稿");
		return record;
	}

	private async view(draft: ResourceDraftView): Promise<WorkstationDraft> {
		const id = draft.draft_id;
		const record = await this.record(id);
		const entry = record?.template_id ? (await this.templates.get(record.template_id)).listing : undefined;
		const result = {
			...draft,
			...(record ? { name: record.name } : {}),
			...(entry?.status === "listed" ? { catalog_slug: entry.slug } : {}),
		};
		if (draft.status === "published" || draft.recovery_action !== "replan") return result;
		const resources = await this.resources(id, "GET");
		const overview = await resources.overview(id);
		const current = overview.agents[0];
		if (!record || !current) return { ...result, base_revision: overview.project_revision };
		const { declaration } = await resources.declaration(id, "agent", current.id);
		return {
			...result,
			base_revision: overview.project_revision,
			configuration: {
				name: record.name,
				model: current.model ?? "",
				instructions: typeof declaration.instructions === "string" ? declaration.instructions : "",
				...(record.remote_environment_id ? { remote_environment_id: record.remote_environment_id } : {}),
			},
		};
	}

	private async ensureTemplate(id: string) {
		const record = await this.requireSaved(id);
		if (record.template_id) return { templateId: record.template_id, name: record.name };
		const draft = await this.drafts.get(id, WORKSTATION_OWNER);
		const agent = draft.resources.find((resource) => resource.type === "agent");
		if (draft.status !== "published" || !agent?.version) {
			throw new KitError("conflict", "百炼发布完成后才能上架智能体");
		}
		const prepared = await this.templates.prepareCreation({
			name: record.name,
			category: "general",
			remote_agent_id: agent.remote_id,
			agent_version: agent.version,
			suggested_prompts: [],
			files: [],
			memory_stores: [],
			vault_ids: [],
			...(record.remote_environment_id ? { remote_environment_id: record.remote_environment_id } : {}),
		});
		return this.db.transaction(async () => {
			const linked = await this.record(id);
			if (linked?.template_id) return { templateId: linked.template_id, name: linked.name };
			const template = await this.templates.createPrepared(prepared, WORKSTATION_OWNER);
			await this.db.write((manager) =>
				manager.update(KitWorkstationDraftsEntity, id, { template_id: template.template_id }),
			);
			return { templateId: template.template_id, name: template.name };
		});
	}
}
