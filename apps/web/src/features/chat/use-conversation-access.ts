import { useChat } from "@openagentkit/sdk/chat/hooks";
import { type AgentPermission, KitError } from "@openagentkit/sdk/protocol";
import type { ChatProvider } from "@openagentkit/sdk/providers";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { useSessionDetails } from "@openagentkit/sdk/sessions/hooks";
import { useCallback, useEffect, useState } from "react";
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
	const chat = useChat({ sessionId: detail?.session_id ?? null, provider, historyOnly });
	const [revokedSessionId, setRevokedSessionId] = useState<string | null>(null);
	const streamRevoked = chat.streamError?.code === "forbidden" || chat.streamError?.code === "not_found";
	const revoked = streamRevoked || (sessionId !== null && revokedSessionId === sessionId && !historyOnly);
	const canExecute = !readOnly && !revoked;
	const readableSessionId = revoked ? null : (detail?.session_id ?? null);
	const reloadDetails = details.reload;
	const refreshAccess = useCallback(() => {
		reloadAgents();
		reloadSessions();
		void reloadDetails();
	}, [reloadAgents, reloadSessions, reloadDetails]);
	useRefreshOnFocus(reloadDetails);
	useEffect(() => {
		chat.setMessageFiles(detail?.message_files ?? null);
	}, [chat.setMessageFiles, detail?.message_files]);
	useEffect(() => {
		setRevokedSessionId((current) => (current === sessionId ? current : null));
	}, [sessionId]);
	useEffect(() => {
		if (streamRevoked && sessionId) {
			setRevokedSessionId(sessionId);
			refreshAccess();
		}
	}, [streamRevoked, sessionId, refreshAccess]);
	return {
		chat,
		detail,
		detailError: details.error,
		readOnly,
		historyOnly,
		revoked,
		canExecute,
		readableSessionId,
		refreshAccess,
	};
}
