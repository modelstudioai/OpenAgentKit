import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import { clarificationFunction, clarificationFunctionName, kitLocalFunctions } from "@openagentkit/sdk/protocol";
import {
	executePlannedProject,
	type ResourceActionResult,
	type ResourcePlanResult,
	setDefaultFetch,
} from "@openagentpack/sdk";
import { plannedProtection } from "../shared/write-protection.ts";
import type { ProjectFeedback } from "../types.ts";
import { verifiedKitAgent } from "./sdk-write-protection.ts";

interface Publication {
	endpoint: string;
	project: string;
	remaining: Set<string>;
}

const publication = new AsyncLocalStorage<Publication>();
const record = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

function localName(tool: unknown) {
	return record(tool) && typeof tool.name === "string" && tool.name.startsWith("kit_local_");
}

function clarificationName(tool: unknown) {
	return record(tool) && tool.name === clarificationFunctionName;
}

/**
 * SDK 0.11 的 AgentDecl 只编码内置工具与 MCP。使用公开传输入口，在 SDK 完成所有引用、
 * 版本和审批配置转换后补充固定 Function。进程只在装配时安装一次，无逐请求切换。
 * 只有已确认的创建计划、精确工作空间和 SDK 批次标记同时匹配时才允许合并。
 */
export function installPublicationTransport(send: typeof fetch = (input, init) => fetch(input, init)) {
	setDefaultFetch(async (input, init) => {
		const current = publication.getStore();
		if (!current || init?.method !== "POST" || String(input) !== current.endpoint) return send(input, init);
		const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
		if (!record(body) || !record(body.metadata) || body.metadata["agents.project"] !== current.project)
			throw new Error("无法核验 Agent 发布批次");
		const resource = body.metadata["agents.resource"];
		if (typeof resource !== "string" || resource !== body.name || !current.remaining.delete(resource))
			throw new Error("Agent 未在本次创建计划中或已执行");
		if (
			!Array.isArray(body.tools) ||
			!body.tools.every(record) ||
			body.tools.some((tool) => localName(tool) || clarificationName(tool))
		)
			throw new Error("Agent 工具声明无效或使用了 Kit 保留名称");
		return send(input, {
			...init,
			redirect: "error",
			body: JSON.stringify({
				...body,
				tools: [...body.tools, ...kitLocalFunctions(), clarificationFunction()],
			}),
		});
	});
}

async function verifyAgent(planned: ResourcePlanResult, result: ResourceActionResult): Promise<ResourceActionResult> {
	const { remoteId, version } = result.resource ?? {};
	// 资源已创建，回读故障也要保留本批回执，交由发布对账处理。
	const agent = await verifiedKitAgent(planned.executionContext, remoteId, version).catch(() => undefined);
	if (!agent)
		return unverified(
			result,
			"publication.local_functions_unverified",
			"新建 Agent 的 Kit Function 入口未能核实，请核对发布版本",
		);
	const expected = plannedProtection(planned.executionContext.config.agents?.[result.action.address.name]);
	if (expected && !isDeepStrictEqual(expected, agent.protectedTools))
		return unverified(
			result,
			"publication.write_protection_unverified",
			"新建 Agent 的云端工具权限与受限计划不符，请核对发布版本",
		);
	return result;
}

function unverified(result: ResourceActionResult, code: string, message: string): ResourceActionResult {
	// 保留实际创建回执，禁止把校验失败误判为未写入或自动重发。
	return {
		...result,
		status: "failed",
		errorInfo: {
			code,
			phase: "execute",
			message,
			mutationStarted: true,
			retryable: false,
		},
	};
}

export async function executeKitPublication(baseUrl: string, planned: ResourcePlanResult, feedback?: ProjectFeedback) {
	const creating = planned.plan.actions.filter((a) => a.action === "create" && a.address.type === "agent");
	const scope: Publication = {
		project: planned.executionContext.projectName,
		endpoint: `${baseUrl}/agents`,
		// agents.resource 使用 SDK 解析后的远端名称，address.name 是 YAML 声明键。
		remaining: new Set(
			creating.map(({ address }) => planned.executionContext.config.agents?.[address.name]?.name ?? address.name),
		),
	};
	const result = await publication.run(scope, () =>
		executePlannedProject(planned, {
			policy: "force",
			resultDetail: "structured",
			onFeedback: feedback ? (event) => feedback.log(event.type) : undefined,
		}),
	);
	if (!creating.length || result.outcome !== "succeeded") return result;
	const results = [];
	for (const item of result.results) {
		const created =
			item.status === "success" && item.action.action === "create" && item.action.address.type === "agent";
		results.push(created ? await verifyAgent(planned, item) : item);
	}
	if (scope.remaining.size || results.some((item) => item.status === "failed"))
		return { ...result, results, outcome: "unknown" as const, partial: true, mutationStarted: true };
	return result;
}
