import type { ChatMessage, MessagePart } from "../messages/types.ts";
import { functionThreadOf } from "../protocol/events.ts";
import {
	readApprovalResponse,
	readToolApprovalRequest,
	type ToolApproval,
	toolApprovalKey,
} from "../protocol/tool-approvals.ts";
import type { EventEntry } from "./projection.ts";

type Tool = Extract<MessagePart, { type: "tool" }>;
type Status = NonNullable<Tool["approvalStatus"]>;
type Approval = Omit<ToolApproval, "status"> & { status: Exclude<Status, "denied"> };
type Outcome = { result: "allow" | "deny"; thread?: string | null };

// 审批卡只保留当前待办。即使卡片已撤下，工具回执到达前仍需保留本轮的审批结果。
function currentEvidence(entries: readonly EventEntry[], start: number) {
	const requests = new Map<string, { request: ToolApproval; thread: string | null }>();
	const results = new Map<string, Outcome>();
	for (let i = start; i < entries.length; i++) {
		const { event } = entries[i]!;
		const response = readApprovalResponse(event);
		if (response) {
			const explicit = event.metadata?.thread_id ?? event.metadata?.session_thread_id;
			results.set(response.key, {
				result: response.result,
				thread: explicit == null ? undefined : functionThreadOf(event),
			});
			continue;
		}
		const request = readToolApprovalRequest(event);
		if (!request) continue;
		// threadIdOf 只用于子线程分组。展示匹配使用原始线程，不改变服务端决策路由。
		requests.set(toolApprovalKey(request.batch_id, request.call_id), { request, thread: functionThreadOf(event) });
	}
	return { requests, results };
}

function matches(part: Tool, request: Pick<ToolApproval, "call_id" | "name" | "tool_type">, thread?: string | null) {
	const kind = part.toolRequest?.kind;
	return (
		part.toolId === request.call_id &&
		part.name === request.name &&
		(thread == null || part.toolRequest?.threadId === thread) &&
		((kind === "tool_call" && request.tool_type === "builtin") || (kind === "mcp_call" && request.tool_type === "mcp"))
	);
}

function displayStatus(active: Approval | undefined, outcome: Outcome | undefined): Status {
	const result = outcome?.result ?? active?.result;
	if (result === "deny") return "denied";
	if (result === "allow") return "submitted";
	if (!active || (active.status === "pending" && !active.actionable)) return "stale";
	return active.status;
}

function consistent(request: ToolApproval, thread: string, active?: Approval, outcome?: Outcome) {
	if (outcome?.thread !== undefined && outcome.thread !== thread) return false;
	if (!active) return true;
	return (
		active.request_event_id === request.request_event_id &&
		(!active.session_thread_id || active.session_thread_id === thread) &&
		active.name === request.name &&
		active.tool_type === request.tool_type
	);
}

function stepStatus(
	tool: Tool,
	{ requests, results }: ReturnType<typeof currentEvidence>,
	approvals: readonly Approval[],
) {
	// 当前批次优先。缺失原始请求时只能提示核对，不能把查询结果猜到默认线程。
	for (const active of approvals) {
		const key = toolApprovalKey(active.batch_id, active.call_id);
		const original = requests.get(key);
		const thread = original?.thread ?? active.session_thread_id;
		if (thread?.startsWith("sthr_") || !matches(tool, active, thread)) continue;
		const outcome = results.get(key);
		if (!original?.thread || !consistent(original.request, original.thread, active, outcome)) return "stale";
		return displayStatus(active, outcome);
	}

	// 待办已经撤下时，以本轮最后一条匹配的请求及其回执为准。
	let status: Status | undefined;
	for (const [key, { request, thread }] of requests) {
		if (thread?.startsWith("sthr_") || !matches(tool, request, thread)) continue;
		const outcome = results.get(key);
		status = thread && consistent(request, thread, undefined, outcome) ? displayStatus(undefined, outcome) : "stale";
	}
	return status;
}

/** 只修饰本轮尚无工具结果的云端分片，不改变审批卡集合、可操作性或请求内容。 */
export function projectApprovalDisplay(
	messages: ChatMessage[],
	entries: readonly EventEntry[],
	approvals: readonly Approval[],
	turnStart: { entry: number; message: number },
) {
	const runningCloud = (part: MessagePart): part is Tool =>
		part.type === "tool" && part.toolSource === "cloud" && part.status === "running";
	let evidence: ReturnType<typeof currentEvidence> | undefined;
	let result = messages;
	// 引导气泡前后可能各有一条助手消息，未出结果的调用仍属于同一轮。
	for (let i = turnStart.message; i < messages.length; i++) {
		const message = messages[i]!;
		if (message.role !== "assistant" || !message.parts.some(runningCloud)) continue;
		evidence ??= currentEvidence(entries, turnStart.entry);
		if (!evidence.requests.size && !approvals.length) break;
		const current = evidence;
		const parts = message.parts.map((part) => {
			if (!runningCloud(part)) return part;
			const approvalStatus = stepStatus(part, current, approvals);
			return approvalStatus ? { ...part, approvalStatus } : part;
		});
		if (result === messages) result = [...messages];
		result[i] = { ...message, parts };
	}
	return result;
}
