import { z } from "zod";
import { eventDataOf, type SessionEvent, sessionStatusOf, stopReasonOf } from "./events.ts";

const id = z.string().regex(/^[a-zA-Z0-9_:\-+=./]{1,220}$/u);
const task = z.strictObject({
	round: id,
	target: id,
	objective: z.string().trim().min(1).max(24000),
	path: z
		.string()
		.trim()
		.min(1)
		.max(2048)
		.regex(/^[^\p{Cc}]+$/u)
		.optional(),
	write: z.boolean().optional(),
});
const result = z.strictObject({
	status: z.enum(["done", "failed", "unknown", "cancelled"]),
	text: z.string().min(1).max(24000),
});

export interface LocalAgentTurn {
	/** 宿主在发题时冻结的原轮次、发送回执和本轮允许的目标。 */
	round: string;
	turnEventId: string;
	targets: readonly { target: string; writable: boolean }[];
}

export interface LocalAgentRequest {
	requestEventId: string;
	callId: string;
	threadId?: string;
	task: z.infer<typeof task>;
}

function thread(event: SessionEvent) {
	const { thread_id, session_thread_id } = event.metadata ?? {};
	if (thread_id != null && session_thread_id != null && thread_id !== session_thread_id) return null;
	const value = thread_id ?? session_thread_id;
	if (value == null || value === "thrd_main") return;
	return typeof value === "string" && /^thrd_[\w-]+$/.test(value) ? value : null;
}

function decode(value: unknown): unknown {
	if (typeof value !== "string") return value;
	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
}

function completed(event: SessionEvent) {
	const status = event.metadata?.event_status;
	return (status == null || status === "completed") && !event.is_error && event.metadata?.is_error !== true;
}

function isSingleDelivery(events: readonly SessionEvent[], request: SessionEvent, callId: string, turnId: string) {
	if (events.filter((event) => event.event_id === turnId).length !== 1) return false;
	return !events.some((event) => {
		if (event === request) return false;
		if (event.event_id === request.event_id) return true;
		if (event.type !== "function_call_output" && event.type !== "function_call") return false;
		return event.content?.some(
			({ type, data }) =>
				type === "data" && data !== null && typeof data === "object" && "call_id" in data && data.call_id === callId,
		);
	});
}

// 会话详情可能仍返回已过期的 pending ID。历史中的终态或不同待办不能签发新的开工许可。
function agreesWithHistory(events: readonly SessionEvent[], request: SessionEvent, callId: string) {
	const later = events.slice(events.indexOf(request) + 1);
	const states = later.filter((event) => event.type === "session_status");
	if (!states.length) return true;
	return states.every((event) => {
		const reason = stopReasonOf(event);
		if (!completed(event) || sessionStatusOf(event) !== "idle" || reason?.type !== "requires_action") return false;
		const ids = reason.pending_function_call_ids;
		return ids === undefined || (Array.isArray(ids) && ids.length === 1 && ids[0] === callId);
	});
}

function matchingRequest(user: SessionEvent, current: readonly SessionEvent[]) {
	if (current.some((e) => e.type === "interrupt" || e.type === "error")) return;
	const calls = current.filter((e) => e.type === "function_call" && eventDataOf(e)?.name === "run_local_agent");
	const [request] = calls;
	if (calls.length !== 1 || !request?.event_id || request.role !== "assistant" || !completed(request)) return;
	const threadId = thread(request);
	if (threadId === null || threadId !== thread(user)) return;
	return { request, threadId, requestEventId: request.event_id };
}

/**
 * 接收同一会话按时间升序的完整事件和最新待办。只解析单笔提议，拒绝已回答、跨轮和跨线程的调用。
 * 宿主在启动前仍须复核设备、文件身份、审批、取消与作业账本，不能把模型参数当成授权。
 */
export function pendingLocalAgentRequest(
	turn: LocalAgentTurn,
	events: readonly SessionEvent[],
	pendingCallIds: readonly string[],
): LocalAgentRequest | undefined {
	const [callId] = pendingCallIds;
	if (!turn.turnEventId || !callId || pendingCallIds.length !== 1) return;
	const start = events.findLastIndex((e) => e.type === "message" && e.role === "user");
	const user = events[start];
	if (!user || user.event_id !== turn.turnEventId || !completed(user)) return;
	const match = matchingRequest(user, events.slice(start + 1));
	if (!match) return;
	const { request, requestEventId, threadId } = match;
	const data = eventDataOf(request);
	if (data?.call_id !== callId || data.is_error === true || request.content?.length !== 1) return;
	if (!isSingleDelivery(events, request, callId, turn.turnEventId) || !agreesWithHistory(events, request, callId))
		return;
	const args = task.safeParse(decode(data.arguments)).data;
	if (!args || args.round !== turn.round) return;
	const matches = turn.targets.filter((entry) => entry.target === args.target);
	if (matches.length !== 1 || (args.write && !matches[0]?.writable)) return;
	return { requestEventId, callId, ...(threadId && { threadId }), task: args };
}

/** 只编码设备已核实的终态，进度、配对信息和本机原生会话 ID 不进入回填。 */
export function localAgentToolResult(request: LocalAgentRequest, value: z.infer<typeof result>) {
	const safe = result.safeParse(value);
	if (!safe.success) throw new Error("本机 Agent 的结果格式无效");
	return {
		type: "function_call_output" as const,
		role: "tool" as const,
		...(request.threadId && { session_thread_id: request.threadId }),
		is_error: safe.data.status !== "done",
		content: [
			{
				type: "data" as const,
				data: {
					call_id: request.callId,
					output: JSON.stringify({ round: request.task.round, call: request.callId, result: safe.data }),
				},
			},
		],
	};
}
