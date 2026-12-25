import { createArtifactActions } from "@openagentkit/sdk/files";
import { useArtifactActions } from "@openagentkit/sdk/files/hooks";
import type { ArtifactDescriptor } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { useCallback, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { createArtifactHost, type HostCapabilities } from "../../lib/host.ts";
import { createSessionArtifacts } from "../../lib/session-artifacts.ts";
import { useHtmlPreviewController } from "./use-html-preview.ts";

export function useConversationArtifacts({
	client,
	sessionId,
	running,
	delivered,
	host,
	asideOpen = true,
}: {
	client: KitClient;
	sessionId: string | null;
	running: boolean;
	delivered: ArtifactDescriptor[];
	host: HostCapabilities;
	asideOpen?: boolean;
}) {
	const preview = useHtmlPreviewController(host);
	const artifactHost = useMemo(() => createArtifactHost(host, preview.host), [host, preview.host]);
	const previewActions = useMemo(
		() => (sessionId ? createArtifactActions(client, artifactHost) : null),
		[client, artifactHost, sessionId],
	);
	const closePreview = preview.close;
	// 会话切换时在绘制前关闭旧面板，并取消读取，防止 SDK 把被关闭的预览回退成下载。
	useLayoutEffect(() => {
		closePreview();
		return () => previewActions?.dispose();
	}, [previewActions, closePreview]);

	const feed = useMemo(() => createSessionArtifacts(client, sessionId), [client, sessionId]);
	const remote = useSyncExternalStore(feed.subscribe, feed.getSnapshot, feed.getSnapshot);
	useLayoutEffect(() => feed.start(), [feed]);
	useLayoutEffect(() => feed.setActivity(running, asideOpen), [feed, running, asideOpen]);
	const artifacts = feed.project(remote.files, sessionId ? delivered : []);
	const loading = remote.loading && !artifacts.length;
	const open = useCallback(
		async (id: string, contentType?: string) => {
			try {
				await previewActions?.open(id, { sessionId: sessionId ?? undefined, artifacts, contentType });
			} catch (error) {
				if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
			}
		},
		[previewActions, sessionId, artifacts],
	);
	const { download } = useArtifactActions({ client, host: artifactHost, sessionId: sessionId ?? undefined, artifacts });
	return { preview, artifacts, loading, error: remote.error, retry: feed.retry, open, download };
}
