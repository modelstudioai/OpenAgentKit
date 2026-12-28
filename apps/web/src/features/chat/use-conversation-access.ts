import { useChat } from "@openagentkit/sdk/chat/hooks";
import { type AgentPermission, KitError } from "@openagentkit/sdk/protocol";
import type { ChatProvider } from "@openagentkit/sdk/providers";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { useSessionDetails } from "@openagentkit/sdk/sessions/hooks";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRefreshOnFocus } from "../../lib/use-refresh-on-focus.ts";

function accessDenied(code?: string) {
	return code === "forbidden" || code === "not_found";
}

export function isConversationAccessError(error: unknown) {
	return error instanceof KitError && accessDenied(error.code);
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
	const previous = details.data?.session_id === sessionId ? details.data : null;
	const detail = details.readFailure ? null : previous;
	const historyOnly = previous?.history_only === true;
	const readOnly = historyOnly || (sessionId ? previous?.permission : agentPermission) === "read";
	const [revocation, setRevocation] = useState<{ sessionId: string } | null>(null);
	const blocked = revocation?.sessionId === sessionId ? revocation : null;
	// 停用旧订阅，恢复权限后让 SDK 为同一会话创建新连接。
	const chat = useChat({ sessionId: blocked ? null : (detail?.session_id ?? null), provider, historyOnly });
	const streamRevoked = accessDenied(chat.streamError?.code);
	const revoked = streamRevoked || blocked !== null;
	const canExecute = !readOnly && !revoked && !details.readFailure;
	// 临时读失败只保留同会话在途写入的回执归属，不能据此开流或发起新写入。
	const receiptSessionId =
		readOnly || revoked || details.readFailure === "other" ? null : (previous?.session_id ?? null);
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
		receiptSessionId,
		reloadDetails,
		refreshAccess,
	};
}
