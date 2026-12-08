import { useArtifactActions } from "@openagentkit/sdk/files/hooks";
import type { ArtifactDescriptor } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { createArtifactHost, type HostCapabilities } from "../../lib/host.ts";
import { createArtifactPoller, loadSessionArtifacts, mergeArtifacts } from "../../lib/session-artifacts.ts";

export function useConversationArtifacts({
	client,
	sessionId,
	running,
	delivered,
	host,
	onError,
}: {
	client: KitClient;
	sessionId: string | null;
	running: boolean;
	delivered: ArtifactDescriptor[];
	host: HostCapabilities;
	onError: (message: string) => void;
}) {
	const { t } = useTranslation("chat");
	const artifactHost = useMemo(() => createArtifactHost(host), [host]);
	const [remoteArtifacts, setRemoteArtifacts] = useState<ArtifactDescriptor[]>([]);
	const [version, setVersion] = useState(0);
	const currentSession = useRef<string | null>(null);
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
		if (currentSession.current !== sessionId) {
			currentSession.current = sessionId;
			setRemoteArtifacts([]);
		}
		if (!sessionId) return;
		const controller = new AbortController();
		void loadSessionArtifacts(client, sessionId, controller.signal)
			.then((files) => {
				if (!controller.signal.aborted) setRemoteArtifacts(files);
			})
			.catch(() => undefined);
		return () => controller.abort();
	}, [client, sessionId, version]);
	const artifacts = useMemo(() => mergeArtifacts(remoteArtifacts, delivered), [remoteArtifacts, delivered]);
	const actions = useArtifactActions({ client, host: artifactHost, sessionId: sessionId ?? undefined, artifacts });
	const open = useCallback(
		(id: string, contentType?: string) =>
			actions
				.open(id, contentType)
				.catch((error: unknown) => onError(error instanceof Error ? error.message : t("errors.previewFailed"))),
		[actions.open, onError, t],
	);
	const download = useCallback(
		(id: string) =>
			actions
				.download(id)
				.catch((error: unknown) => onError(error instanceof Error ? error.message : t("errors.downloadFailed"))),
		[actions.download, onError, t],
	);
	return { artifacts, open, download };
}
