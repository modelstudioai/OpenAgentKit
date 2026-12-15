import { transformSessionEvent } from "../../messages/merge.ts";
import type { ChatProvider } from "../contract.ts";
import type { KitClient } from "./client.ts";

/** 保留 Kit Server 请求、游标和错误行为，并提供默认消息转换；不自动重发。 */
export function createKitChatProvider(
	client: Pick<
		KitClient,
		"listEvents" | "stream" | "sendMessage" | "interrupt" | "toolApprovals" | "submitToolApproval"
	> &
		Partial<Pick<KitClient, "listThreads" | "listThreadEvents" | "session" | "supports">> &
		Pick<ChatProvider, "readRemoteStatus">,
): ChatProvider {
	const readRemoteStatus =
		client.readRemoteStatus?.bind(client) ??
		(client.session && client.supports?.("session") !== false
			? async (id: string, signal: AbortSignal) => (await client.session!(id, signal)).remote_status
			: undefined);
	return {
		...(readRemoteStatus ? { readRemoteStatus } : {}),
		transformMessage: transformSessionEvent,
		...(client.listEvents ? { listEvents: client.listEvents.bind(client) } : {}),
		...(client.listThreads ? { listThreads: client.listThreads.bind(client) } : {}),
		...(client.listThreadEvents ? { listThreadEvents: client.listThreadEvents.bind(client) } : {}),
		stream: (sessionId, options) => client.stream(sessionId, options),
		sendMessage: (sessionId, body) => client.sendMessage(sessionId, body),
		interrupt: (sessionId) => client.interrupt(sessionId),
		toolApprovals: (sessionId) => client.toolApprovals(sessionId),
		submitToolApproval: (sessionId, decision) => client.submitToolApproval(sessionId, decision),
	};
}
