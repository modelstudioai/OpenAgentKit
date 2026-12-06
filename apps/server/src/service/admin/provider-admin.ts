import { Inject, Injectable } from "@nestjs/common";
import {
	KitError,
	type RemoteSkillSource,
	type UsageCoverage,
	type UsageGranularity,
	type UsageSummary,
	type UsageTrend,
	type UsageTrendPoint,
} from "@openagentkit/sdk/protocol";
import { ApiError, type UsageTimeRange, type UsageTrendRequest } from "@openagentpack/sdk";
import type { ProviderGateway } from "../../gateway/types.ts";
import { KIT_PROVIDER_GATEWAY } from "../../utils/injection-tokens.ts";
import { emptyUsageSummary, emptyUsageTrend, mergeTrends, mergeUsageSummaries } from "../../utils/usage-aggregate.ts";
import { MemberUsageService } from "../shared/member-usage.ts";
import { TemplateCatalogService } from "../shared/templates.ts";

interface UsageWindow {
	start_time?: number;
	end_time?: number;
}

/** 用量汇总时间窗口固定按 UTC+8 拼 RFC 3339 字符串（上游契约），默认最近 7 天。 */
const USAGE_DEFAULT_RANGE_MS = 7 * 24 * 60 * 60 * 1000;
/** 毫秒时间戳 → 带 +08:00 偏移的 RFC 3339（秒级，无毫秒）。 */
function utc8Rfc3339(ms: number) {
	return `${new Date(ms + 8 * 60 * 60 * 1000).toISOString().slice(0, 19)}+08:00`;
}
function usageTimeWindowMs(query: UsageWindow) {
	const end = query.end_time ?? Date.now();
	const start = query.start_time ?? end - USAGE_DEFAULT_RANGE_MS;
	if (start > end) throw new KitError("invalid_request", "时间区间无效：start_time 不能晚于 end_time");
	if (
		!Number.isFinite(new Date(start + 8 * 3600000).getTime()) ||
		!Number.isFinite(new Date(end + 8 * 3600000).getTime())
	)
		throw new KitError("invalid_request", "时间区间超出有效范围");
	return { start, end };
}
function usageTimeRange(query: UsageWindow) {
	const { start, end } = usageTimeWindowMs(query);
	return { start_time: utc8Rfc3339(start), end_time: utc8Rfc3339(end) };
}

/** 「全部」模版口径：逐模版绑定智能体（含已删模版，去重）以 agent 维度查询后合并，非模版智能体不计入。
 * 单个智能体查询失败不打挂整个请求（P2-5）：返回已成功部分的合并并标注 coverage 部分成功。 */
function coverageOf(agentIds: string[], settled: PromiseSettledResult<unknown>[]): UsageCoverage | undefined {
	const missing = agentIds.filter((_, index) => settled[index]?.status === "rejected");
	return missing.length ? { complete: false, missing_agent_ids: missing } : undefined;
}

async function usageSummaryAcrossTemplates(
	gateway: Pick<ProviderGateway, "getUsageSummary">,
	templates: { boundAgentIds(): Promise<string[]> },
	time_range: UsageTimeRange,
): Promise<UsageSummary> {
	const agentIds = await templates.boundAgentIds();
	if (!agentIds.length) return emptyUsageSummary(time_range);
	const settled = await Promise.allSettled(
		agentIds.map((agent_id) => gateway.getUsageSummary({ dimension: "agent", agent_id, time_range })),
	);
	const merged =
		mergeUsageSummaries(settled.flatMap((result) => (result.status === "fulfilled" ? [result.value.data] : []))) ??
		emptyUsageSummary(time_range);
	const coverage = coverageOf(agentIds, settled);
	return coverage ? { ...merged, coverage } : merged;
}
/** 「全部」模版口径：逐模版绑定智能体（含已删模版，去重）以 agent 维度查询后按时间桶合并，非模版智能体不计入。
 * 单个智能体查询失败不打挂整个请求（P2-5）：返回已成功部分的合并并标注 coverage 部分成功。 */
async function usageTrendAcrossTemplates(
	gateway: Pick<ProviderGateway, "getUsageTrend">,
	templates: { boundAgentIds(): Promise<string[]> },
	query: { start_time?: number; end_time?: number; granularity?: UsageGranularity },
): Promise<UsageTrend> {
	const agentIds = await templates.boundAgentIds();
	const granularity: UsageGranularity = query.granularity ?? "day";
	const time_range = usageTimeRange(query);
	if (!agentIds.length) return emptyUsageTrend(time_range, granularity);
	const settled = await Promise.allSettled(
		agentIds.map((agent_id) =>
			usageTrendAggregated(gateway, { dimension: "agent", agent_id, granularity, time_range }),
		),
	);
	// 上游明确还有下一页时，缺少游标会截断成功来源的数据，应整体返回协议错误。
	const fatal = settled.find(
		(result): result is PromiseRejectedResult =>
			result.status === "rejected" && result.reason instanceof UsageTrendPaginationError,
	);
	if (fatal) throw fatal.reason;
	const merged =
		mergeTrends(settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []))) ??
		emptyUsageTrend(time_range, granularity);
	const coverage = coverageOf(agentIds, settled);
	return coverage ? { ...merged, coverage } : merged;
}

const USAGE_TREND_PAGE_SIZE = 100;

/** 单轮分页聚合为单响应。 */
async function usageTrendPages(
	gateway: Pick<ProviderGateway, "getUsageTrend">,
	request: UsageTrendRequest,
): Promise<UsageTrend> {
	let first: UsageTrend | null = null;
	const points: UsageTrendPoint[] = [];
	let pageToken: string | null | undefined;
	do {
		const page = await gateway.getUsageTrend({
			...request,
			page_size: USAGE_TREND_PAGE_SIZE,
			...(pageToken ? { page_token: pageToken } : {}),
		});
		first ??= page.data;
		points.push(...page.data.points);
		if (page.data.has_more && !page.data.next_page_token) throw new UsageTrendPaginationError();
		pageToken = page.data.next_page_token;
	} while (pageToken);
	return { ...first, points, has_more: false, next_page_token: null };
}

/** page_token 15 分钟过期（Provider 410）→ 清空聚合从第一页整轮重查一次（趋势只读幂等）。 */
function isExpiredTrendToken(error: unknown): boolean {
	return error instanceof ApiError && error.statusCode === 410;
}

async function usageTrendAggregated(
	gateway: Pick<ProviderGateway, "getUsageTrend">,
	request: UsageTrendRequest,
): Promise<UsageTrend> {
	let trend = await usageTrendPages(gateway, request).catch((error: unknown) => {
		if (!isExpiredTrendToken(error)) throw error;
		return null;
	});
	if (!trend) trend = await usageTrendPages(gateway, request);
	return trend;
}
class UsageTrendPaginationError extends KitError {
	constructor() {
		super("provider_error", "用量趋势缺少下一页游标，请稍后重试", { retryable: true });
	}
}

@Injectable()
export class ProviderAdminService {
	constructor(
		@Inject(KIT_PROVIDER_GATEWAY) private readonly gateway: ProviderGateway,
		@Inject(TemplateCatalogService) private readonly templates: TemplateCatalogService,
		@Inject(MemberUsageService) private readonly memberUsage: MemberUsageService,
	) {}

	listAgents() {
		return this.gateway.listRemoteAgents();
	}

	listAgentVersions(agentId: string) {
		return this.gateway.listRemoteAgentVersions(agentId);
	}

	async agentVersionDetail(agentId: string, version: number) {
		const detail = await this.gateway.getRemoteAgentVersionDetail(agentId, version);
		if (!detail) throw new KitError("not_found", "智能体版本不存在或已不可用");
		return detail;
	}

	listEnvironments() {
		return this.gateway.listRemoteEnvironments();
	}

	async environmentDetail(environmentId: string) {
		const detail = await this.gateway.getRemoteEnvironment(environmentId);
		if (!detail) throw new KitError("not_found", "环境不存在或已不可用");
		return detail;
	}

	listFiles() {
		return this.gateway.listRemoteFiles();
	}

	listVaults() {
		return this.gateway.listRemoteVaults();
	}

	async vaultDetail(vaultId: string) {
		const detail = await this.gateway.getRemoteVaultDetail(vaultId);
		if (!detail) throw new KitError("not_found", "密钥库不存在或已不可用");
		return detail;
	}

	listMemoryStores() {
		return this.gateway.listRemoteMemoryStores();
	}

	async memoryStoreConfiguration(storeId: string) {
		const data = await this.gateway.getRemoteMemoryStoreConfiguration(storeId);
		if (!data) throw new KitError("not_found", "记忆库不存在或已归档");
		return data;
	}

	listSkills(source: RemoteSkillSource) {
		return this.gateway.listRemoteSkills(source);
	}

	async usageSummary(query: UsageWindow & { session_id?: string; agent_id?: string }): Promise<UsageSummary> {
		const { gateway, templates, memberUsage } = this;
		if (query.session_id) {
			if (await memberUsage.isDeletedSession(query.session_id)) return emptyUsageSummary();
			return (await gateway.getUsageSummary({ dimension: "session", session_id: query.session_id })).data;
		}
		const time_range = usageTimeRange(query);
		if (!query.agent_id) return usageSummaryAcrossTemplates(gateway, templates, time_range);
		return (await gateway.getUsageSummary({ dimension: "agent", agent_id: query.agent_id, time_range })).data;
	}

	usageTrend(query: UsageWindow & { agent_id?: string; granularity?: UsageGranularity }) {
		const { gateway, templates } = this;
		if (!query.agent_id) return usageTrendAcrossTemplates(gateway, templates, query);
		return usageTrendAggregated(gateway, {
			dimension: "agent",
			agent_id: query.agent_id,
			time_range: usageTimeRange(query),
			granularity: query.granularity ?? "day",
		});
	}
}
