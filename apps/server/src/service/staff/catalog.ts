import { Inject, Injectable } from "@nestjs/common";
import { AgentDetailSchema, AgentSummarySchema, KitError } from "@openagentkit/sdk/protocol";
import type { ProviderGateway } from "../../gateway/types.ts";
import { KIT_PROVIDER_GATEWAY } from "../../utils/injection-tokens.ts";
import { CatalogService } from "../shared/catalog.ts";

@Injectable()
export class StaffCatalogService {
	constructor(
		@Inject(CatalogService) private readonly catalog: CatalogService,
		@Inject(KIT_PROVIDER_GATEWAY) private readonly gateway: ProviderGateway,
	) {}

	async listPublished(subject: string) {
		return (await this.catalog.publishedForMember(subject)).map((entry) => AgentSummarySchema.parse(entry));
	}

	async requirePublished(subject: string, slug: string, permission: "read" | "use" = "read") {
		const [entry] = await this.catalog.publishedForMember(subject, slug);
		if (!entry) throw new KitError("not_found", "智能体不存在或不可访问");
		if (permission === "use" && entry.permission !== "use")
			throw new KitError("forbidden", "只有查看权限，无法创建会话");
		return entry;
	}

	async publishedDetail(subject: string, slug: string) {
		const entry = await this.requirePublished(subject, slug);
		// 目录原始记忆配置不公开，网关只返回名称和描述。
		const { memory_stores: catalogMemories, ...catalogEntry } = entry;
		const detail = AgentDetailSchema.parse(catalogEntry);
		const { gateway } = this;
		try {
			const resources = await gateway.getRemoteAgentResources(entry.remote_agent_id);
			if (resources) detail.resources = resources;
		} catch {
			// 远端读取失败时，资源面板按缺省渲染。
		}
		if (catalogMemories?.length) {
			try {
				detail.memory_stores = await gateway.getAgentMemoryStores(catalogMemories);
			} catch {
				// 远端读取失败时省略记忆库。
			}
		}
		return detail;
	}

	async matchingEntryIds(query: string) {
		const search = query.toLowerCase();
		return (await this.catalog.list())
			.filter((agent) => agent.slug.toLowerCase().includes(search) || agent.display_name.toLowerCase().includes(search))
			.map((agent) => agent.id);
	}
}
