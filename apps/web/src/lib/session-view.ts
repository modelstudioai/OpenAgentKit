import type { ChatSnapshot } from "@openagentkit/sdk/chat";
import type { SessionDetail } from "@openagentkit/sdk/protocol";

type ChatState = Pick<
	ChatSnapshot,
	"connection" | "historyLoaded" | "streamError" | "canSend" | "turnRunning" | "phase"
>;
const closed = new Set(["archived", "deleted", "removed", "terminated"]);

/** React 和 Vue 使用相同的历史展示、操作与重试条件。新会话仍由 Composer 先创建再发送。 */
export function getSessionView(
	chat: ChatState,
	sessionId: string | null,
	canExecute: boolean,
	detail: Pick<SessionDetail, "status" | "remote_status"> | null,
) {
	const writable = canExecute && !closed.has(detail?.status ?? "") && !closed.has(detail?.remote_status ?? "");
	const active = sessionId !== null && writable;
	const ready = active && chat.historyLoaded && chat.connection === "connected" && !chat.streamError;
	const syncing = chat.connection === "connecting" || chat.connection === "reconnecting";
	const denied = ["forbidden", "not_found", "unauthorized"].includes(chat.streamError?.code ?? "");
	// SSE 正常结束时不一定有错误。首次挂载也是 disconnected，此时尚未取得历史。
	const ended = active && chat.historyLoaded && chat.connection === "disconnected";
	const unavailable = sessionId !== null && !syncing && (ended || !!chat.streamError);
	return {
		unavailable,
		canRetry: unavailable && active && !denied,
		canSend: sessionId === null ? canExecute : ready && chat.canSend,
		canControl: ready,
		canStop: ready && chat.turnRunning && chat.phase !== "stopping",
	};
}
