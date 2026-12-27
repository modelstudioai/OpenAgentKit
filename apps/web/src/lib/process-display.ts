import type { ChatToolApproval } from "@openagentkit/sdk/chat";
import type { ChatMessage, MessagePart } from "@openagentkit/sdk/messages";
import { normalizeFunctionThread } from "@openagentkit/sdk/protocol";
import type { LocalToolsState } from "@openagentkit/sdk/sessions";

export const processDisplays = ["detailed", "compact"] as const;
export type ProcessDisplay = (typeof processDisplays)[number];

export function processPreference(baseUrl: string, memberId?: string) {
	const key = `kit:process-display:${JSON.stringify([baseUrl, memberId])}`;
	return {
		read(): ProcessDisplay {
			try {
				return localStorage.getItem(key) === "compact" ? "compact" : "detailed";
			} catch {
				return "detailed";
			}
		},
		write(mode: ProcessDisplay) {
			try {
				localStorage.setItem(key, mode);
			} catch {
				// 浏览器未开放存储时，仍保留当前工作区的内存选择。
			}
		},
	};
}

type Tool = Extract<MessagePart, { type: "tool" }>;
type Wait = "connect" | "resend" | "paused" | "confirm" | "checking";
type LocalState = Pick<
	LocalToolsState,
	"awaitingConnection" | "waitingReason" | "pending" | "errorCode" | "enabled" | "executingRequestId"
>;

function localWait(tool: Tool, local: LocalState): Wait | undefined {
	if (local.errorCode) return "paused";
	if (local.awaitingConnection) return local.waitingReason === "catalog" ? "connect" : "resend";
	const call = local.pending;
	const request = tool.toolRequest;
	if (
		call &&
		request?.kind === "function_call" &&
		request.eventId === call.request_event_id &&
		request.threadId === normalizeFunctionThread(call.session_thread_id) &&
		tool.toolId === call.call_id
	)
		return "confirm";
	// 收到 Function 请求时可能还未完成授权核验，不能据此断言已在执行。
	if (!local.enabled || call || !request?.eventId || local.executingRequestId !== request.eventId) return "checking";
}

// 云端审批事件与调用事件的 ID 不同。来源、类型、原线程、调用 ID 和名称须同时吻合。
function cloudMatch(tool: Tool, approval: ChatToolApproval) {
	const request = tool.toolRequest;
	if (!request || tool.toolSource !== "cloud" || tool.toolId !== approval.call_id || tool.name !== approval.name)
		return false;
	return (
		(request.kind === "tool_call" && approval.tool_type === "builtin") ||
		(request.kind === "mcp_call" && approval.tool_type === "mcp")
	);
}

function cloudStepId(tools: Tool[], approval: ChatToolApproval) {
	if (!approval.actionable || approval.status !== "pending" || approval.session_thread_id?.startsWith("sthr_")) return;
	const targets = tools.filter(
		(part) =>
			cloudMatch(part, approval) &&
			(!approval.session_thread_id || part.toolRequest?.threadId === approval.session_thread_id),
	);
	const part = targets.length === 1 ? targets[0] : undefined;
	if (part?.toolRequest?.threadId === normalizeFunctionThread(approval.session_thread_id)) return part.id;
}

/** 仅把当前消息中可确认的等待状态传给 UI，以分片 ID 隔离同名或复用调用 ID 的步骤。 */
export function toolWaits(
	mode: ProcessDisplay,
	readOnly: boolean,
	message: ChatMessage | undefined,
	approvals: readonly ChatToolApproval[],
	local: LocalState,
) {
	if (mode !== "compact" || readOnly || message?.role !== "assistant") return;
	const tools = message.parts.filter((part): part is Tool => part.type === "tool" && part.status === "running");
	if (!tools.length) return;
	const waits = new Map<string, Wait>();
	for (const part of tools) {
		if (!part.id || part.toolSource !== "local") continue;
		const wait = localWait(part, local);
		if (wait) waits.set(part.id, wait);
	}
	for (const approval of approvals) {
		const id = cloudStepId(tools, approval);
		if (id) waits.set(id, "confirm");
	}
	return waits;
}
