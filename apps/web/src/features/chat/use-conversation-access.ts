import { useChat } from "@openagentkit/sdk/chat/hooks";
import { type AgentPermission, KitError } from "@openagentkit/sdk/protocol";
import type { ChatProvider } from "@openagentkit/sdk/providers";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { useSessionDetails } from "@openagentkit/sdk/sessions/hooks";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRefreshOnFocus } from "../../lib/use-refresh-on-focus.ts";

export function isConversationAccessError(error: unknown) {
	return error instanceof KitError && (error.code === "forbidden" || error.code === "not_found");
}

export function useConversationAccess({
	client,
	provider,
	sessionId,
	agentPermission,
	reloadAgents,
	reloadSessions,
}: {
	client: KitClient;
	provider: ChatProvider;
	sessionId: string | null;
	agentPermission?: AgentPermission;
	reloadAgents: () => void;
	reloadSessions: () => void;
}) {
	const details = useSessionDetails({ client, sessionId });
	const detail = !details.error && details.data?.session_id === sessionId ? details.data : null;
	const historyOnly = detail?.history_only === true;
	const readOnly = historyOnly || (sessionId ? detail?.permission : agentPermission) === "read";
	const [revocation, setRevocation] = useState<{ sessionId: string } | null>(null);
	const blocked = revocation?.sessionId === sessionId ? revocation : null;
	// 停用旧订阅，恢复权限后让 SDK 为同一会话创建新连接。
	const chat = useChat({ sessionId: blocked ? null : (detail?.session_id ?? null), provider, historyOnly });
	const streamRevoked = chat.streamError?.code === "forbidden" || chat.streamError?.code === "not_found";
	const revoked = streamRevoked || blocked !== null;
	const canExecute = !readOnly && !revoked && !details.error;
	const readableSessionId = revoked ? null : (detail?.session_id ?? null);
	const reloadDetails = details.reload;
	const attemptedSession = useRef<string | null>(null);
	const reloadAccess = useCallback(
		async (automatic = false) => {
			const fresh = await reloadDetails();
			if (!blocked || fresh?.session_id !== blocked.sessionId) return;
			// 详情可读而实时连接持续拒绝时，只自动重连一次。聚焦可重新核对。
			if (automatic && !fresh.history_only && attemptedSession.current === blocked.sessionId) return;
			attemptedSession.current = blocked.sessionId;
			setRevocation((current) => (current === blocked ? null : current));
		},
		[blocked, reloadDetails],
	);
	const refreshAccess = useCallback(
		(automatic = false) => {
			reloadAgents();
			reloadSessions();
			void reloadAccess(automatic);
		},
		[reloadAgents, reloadSessions, reloadAccess],
	);
	useRefreshOnFocus(blocked ? refreshAccess : reloadDetails);
	useEffect(() => {
		chat.setMessageFiles(detail?.message_files ?? null);
	}, [chat.setMessageFiles, detail?.message_files]);
	useEffect(() => {
		setRevocation((current) => (current?.sessionId === sessionId ? current : null));
	}, [sessionId]);
	useEffect(() => {
		if (chat.connected || attemptedSession.current !== sessionId) attemptedSession.current = null;
	}, [chat.connected, sessionId]);
	useEffect(() => {
		if (streamRevoked && sessionId && !blocked) setRevocation({ sessionId });
	}, [streamRevoked, sessionId, blocked]);
	useEffect(() => {
		if (blocked) refreshAccess(true);
	}, [blocked, refreshAccess]);
	return {
		chat,
		detail,
		detailError: details.error,
		readOnly,
		historyOnly,
		revoked,
		canExecute,
		readableSessionId,
		reloadDetails,
		refreshAccess,
	};
}
