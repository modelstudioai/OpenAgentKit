import { KitError } from "@openagentkit/sdk/protocol";
import { getRemoteAgent, getSession, type ProjectRuntimeContext, sendRemoteSessionEvents } from "@openagentpack/sdk";
import { z } from "zod";
import type { AgentsFunctionDefinition } from "./agents-chat-tools.ts";
import { sessionEventError } from "./session-event-error.ts";
import type { ProviderGateway } from "./types.ts";

const name = z.string().min(1);
const configs = z.array(z.looseObject({ name })).optional();
const tools = z.array(
	z.discriminatedUnion("type", [
		z.looseObject({
			type: z.literal("function"),
			name,
			description: z.string(),
			parameters: z.record(z.string(), z.unknown()),
		}),
		z.looseObject({ type: z.literal("builtin_toolkit"), configs }),
		z.looseObject({ type: z.literal("mcp_toolkit"), mcp_server_name: name, configs }),
	]),
);
const sessionState = z.object({
	id: name,
	status: z.string(),
	agent: z.object({ tools: z.array(z.object({ type: name, name: z.string().optional() })).nullish() }),
	stop_reason: z
		.object({
			type: name,
			pending_call_ids: z.array(name).optional(),
			pending_function_call_ids: z.array(name).optional(),
			pending_batch_id: name.nullish(),
		})
		.nullish(),
});

function pendingFunctions(state: z.infer<typeof sessionState>) {
	const { status, agent, stop_reason: stop } = state;
	const registered = (agent.tools ?? []).flatMap((tool) => (tool.type === "function" && tool.name ? [tool.name] : []));
	if (status !== "idle" || stop?.type !== "requires_action") return { registered, pendingCallIds: [] };
	const functions = stop.pending_function_call_ids;
	// 新合同将本地函数与服务端审批分列；旧合同用批次和历史事件区分。
	const pending = functions ?? stop.pending_call_ids ?? [];
	const approvals = functions !== undefined && stop.pending_call_ids?.some((id) => !functions.includes(id));
	return {
		registered,
		pendingCallIds: [...new Set(pending)],
		...(approvals ? { hasPendingApprovals: true } : {}),
		...(functions === undefined && stop.pending_batch_id ? { batchId: stop.pending_batch_id } : {}),
	};
}

const outputEcho = z.object({
	type: z.literal("function_call_output").optional(),
	role: z.literal("tool").optional(),
	content: z.tuple([z.object({ type: z.literal("data"), data: z.object({ call_id: name }) })]).optional(),
});

function validateId(id: string) {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new KitError("invalid_request", "远端资源 ID 格式无效");
}

// 这版 SDK 的 getSession 和 sendRemoteSessionEvents 不接受 signal。调用方有界退出，
// 已经发出的 POST 若未收到回执，只能由调用方读取当前状态进行对账。
async function withDeadline<T>(signal: AbortSignal, failure: string, task: (deadline: AbortSignal) => Promise<T>) {
	const deadline = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
	deadline.throwIfAborted();
	let cancel!: () => void;
	const aborted = new Promise<never>((_, reject) => {
		cancel = () => reject(deadline.reason);
		deadline.addEventListener("abort", cancel, { once: true });
	});
	try {
		return await Promise.race([task(deadline), aborted]);
	} catch (error) {
		signal.throwIfAborted();
		// retryable 仅供事件订阅重连，已登记的调用不重新执行或 POST。
		throw sessionEventError(error, { transient: failure, permanent: failure });
	} finally {
		deadline.removeEventListener("abort", cancel);
	}
}

export function createMaLocalGateway(
	context: () => Promise<ProjectRuntimeContext>,
	listEvents: ProviderGateway["listEvents"],
) {
	const actions: NonNullable<ProviderGateway["maLocalActions"]> = {
		listEvents,
		async readState(sessionId, signal) {
			validateId(sessionId);
			return withDeadline(signal, "获取本地工具调用状态失败", async (deadline) => {
				const ctx = await context();
				deadline.throwIfAborted();
				const info = await getSession(ctx, sessionId, "bailian");
				const raw = sessionState.safeParse(info.attributes);
				if (!raw.success || raw.data.id !== sessionId) throw new KitError("provider_error", "会话工具快照无效");
				return pendingFunctions(raw.data);
			});
		},
		async postResult(sessionId, callId, result, signal) {
			validateId(sessionId);
			await withDeadline(signal, "无法确认本地工具结果是否已送达", async (deadline) => {
				const ctx = await context();
				deadline.throwIfAborted();
				const receipt = await sendRemoteSessionEvents(
					ctx,
					sessionId,
					[
						{
							type: "function_call_output",
							role: "tool",
							content: [{ type: "data", data: { call_id: callId, output: result.output } }],
							...(result.isError ? { is_error: true } : {}),
						},
					],
					{ provider: "bailian" },
				);
				const echo = z.tuple([outputEcho]).safeParse(receipt.attributes.data);
				if (!receipt.event_ids.length) {
					throw new KitError("provider_error", "无法确认本地工具结果是否已送达", { retryable: true });
				}
				if (
					receipt.event_ids.length !== 1 ||
					!receipt.event_ids[0]?.trim() ||
					(receipt.attributes.data !== undefined &&
						(!echo.success || (echo.data[0].content && echo.data[0].content[0].data.call_id !== callId)))
				) {
					throw new KitError("provider_error", "无法确认本地工具结果是否已送达");
				}
			});
		},
	};

	return {
		actions,
		async bindTools(agentId: string, version: number | undefined, local: readonly AgentsFunctionDefinition[]) {
			validateId(agentId);
			const agent = await getRemoteAgent(await context(), agentId, {
				provider: "bailian",
				version,
				signal: AbortSignal.timeout(6000),
			});
			const resolved = agent.version;
			if (
				agent.id !== agentId ||
				typeof resolved !== "number" ||
				!Number.isSafeInteger(resolved) ||
				resolved < 1 ||
				(version !== undefined && version !== resolved)
			)
				throw new KitError("provider_error", "智能体版本信息不一致");
			// 旧版 GET Agent 将配置放在 config 中，SDK 只把顶层 tools 投影到 agent.tools。
			const inherited =
				agent.tools === undefined
					? z.object({ tools: z.unknown() }).safeParse(agent.attributes?.config).data?.tools
					: agent.tools;
			const parsed = tools.safeParse(inherited);
			if (!parsed.success) throw new KitError("conflict", "无法完整继承智能体工具配置");
			const localNames = new Set(local.map((tool) => tool.name));
			const inheritedNames = parsed.data.flatMap((tool) =>
				tool.type === "function" ? [tool.name] : (tool.configs ?? []).map((config) => config.name),
			);
			if (localNames.size !== local.length || inheritedNames.some((n) => localNames.has(n))) {
				throw new KitError("conflict", "智能体已配置同名本地工具");
			}
			return { agentVersion: resolved, tools: [...parsed.data, ...local] };
		},
	};
}
