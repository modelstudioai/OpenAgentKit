import { createArtifactActions } from "@openagentkit/sdk/files";
import { useArtifactActions } from "@openagentkit/sdk/files/hooks";
import type { ArtifactDescriptor } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createArtifactHost, type HostCapabilities } from "../../lib/host.ts";
import { createArtifactPoller, loadSessionArtifacts, mergeArtifacts } from "../../lib/session-artifacts.ts";
import { useHtmlPreviewController } from "./use-html-preview.ts";

export function useConversationArtifacts({
	client,
	sessionId,
	running,
	delivered,
	host,
}: {
	client: KitClient;
	sessionId: string | null;
	running: boolean;
	delivered: ArtifactDescriptor[];
	host: HostCapabilities;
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

	const [remote, setRemote] = useState<{ sessionId: string; files: ArtifactDescriptor[] } | null>(null);
	// 切会话首拉骨架态：轮询/收尾重拉沿用已有列表，不闪骨架
	const [loading, setLoading] = useState(false);
	const loadedSessionRef = useRef<string | null>(null);
	const [version, setVersion] = useState(0);
	const poller = useMemo(() => createArtifactPoller(() => setVersion((value) => value + 1)), []);
	// 沙箱产物不进事件流，执行期间补取，回合收尾再补一次。
	useEffect(() => {
		if (running && sessionId) {
			poller.start();
			return;
		}
		const wasRunning = poller.running;
		poller.stop();
		if (wasRunning && sessionId) setVersion((value) => value + 1);
	}, [poller, running, sessionId]);
	useEffect(() => () => poller.stop(), [poller]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: version 是轮询及回合收尾的刷新触发器
	useEffect(() => {
		if (!sessionId) {
			loadedSessionRef.current = null;
			setRemote(null);
			setLoading(false);
			return;
		}
		if (loadedSessionRef.current !== sessionId) setLoading(true);
		const controller = new AbortController();
		void loadSessionArtifacts(client, sessionId, controller.signal)
			.then((files) => {
				if (!controller.signal.aborted) {
					loadedSessionRef.current = sessionId;
					setRemote({ sessionId, files });
					setLoading(false);
				}
			})
			.catch(() => {
				if (!controller.signal.aborted) setLoading(false);
			});
		return () => controller.abort();
	}, [client, sessionId, version]);
	const artifacts = useMemo(
		() => mergeArtifacts(remote?.sessionId === sessionId ? remote.files : [], delivered),
		[remote, sessionId, delivered],
	);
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
	return { preview, artifacts, loading, open, download };
}
