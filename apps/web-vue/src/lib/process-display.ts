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
type Wait = "connect" | "resend" | "paused" | "confirm" | "checking" | "unknown" | "receipt" | "verify";
type LocalState = Pick<
	LocalToolsState,
	"awaitingConnection" | "waitingReason" | "pending" | "errorCode" | "enabled" | "executingRequestId"
>;

function localWait(tool: Tool, local: LocalState): Wait | undefined {
	// 不能确认操作结果时，不暗示可安全重新执行。只有目录或授权变化才是明确暂停。
	if (local.errorCode === "execution") return "unknown";
	if (local.errorCode === "receipt") return "receipt";
	if (local.errorCode === "targetChanged") return "paused";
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
	if (local.errorCode) return "verify";
	if (local.awaitingConnection) return local.waitingReason === "catalog" ? "connect" : "resend";
	// 收到 Function 请求时可能还未完成授权核验，不能据此断言已在执行。
	if (!local.enabled || call || !request?.eventId || local.executingRequestId !== request.eventId) return "checking";
}

/** 仅把当前消息中可确认的等待状态传给 UI，以分片 ID 隔离同名或复用调用 ID 的步骤。 */
export function toolWaits(
	mode: ProcessDisplay,
	readOnly: boolean,
	message: ChatMessage | undefined,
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
	return waits;
}
