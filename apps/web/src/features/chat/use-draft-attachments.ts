import { useAttachments } from "@openagentkit/sdk/files/hooks";
import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { resolveHostCapabilities } from "../../lib/host.ts";
import type { NavigateFn, RouteState } from "../../lib/use-route.ts";

/** 附件随当前草稿持有，只在发送进入该 Agent 或本次发送创建会话时交接。 */
export function useDraftAttachments(
	{ view, agentSlug, sessionId }: RouteState,
	navigate: NavigateFn,
	onLeaveDraft: () => void,
) {
	const attachments = useAttachments();
	const { clear, upload } = attachments;
	const host = useMemo(resolveHostCapabilities, []);
	const route = useRef({ view, agentSlug, sessionId });
	const handoff = useRef<Pick<RouteState, "agentSlug" | "sessionId"> | null>(null);
	const revision = useRef(0);
	const clearDraft = useCallback(() => {
		revision.current++;
		clear();
	}, [clear]);

	useLayoutEffect(() => {
		const previous = route.current;
		if (previous.view === view && previous.agentSlug === agentSlug && previous.sessionId === sessionId) return;
		route.current = { view, agentSlug, sessionId };
		const target = handoff.current;
		handoff.current = null;
		if (view === "chat" && target?.agentSlug === agentSlug && target.sessionId === sessionId) return;
		clearDraft();
		onLeaveDraft();
	}, [view, agentSlug, sessionId, clearDraft, onLeaveDraft]);

	useLayoutEffect(
		() => () => {
			revision.current++;
		},
		[],
	);

	const pickFiles = useCallback(
		async (accept?: string) => {
			const before = revision.current;
			const files = await host.pickFiles?.({ multiple: true, accept });
			if (files?.length && before === revision.current) await upload(files);
		},
		[host, upload],
	);
	function continueInChat(agent: string, session: string | null) {
		handoff.current = { agentSlug: agent, sessionId: session };
		navigate({ view: "chat", agent, session }, { replace: session !== null });
	}
	return { ...attachments, clearDraft, pickFiles, continueInChat };
}
