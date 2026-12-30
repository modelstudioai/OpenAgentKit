import { previewableArtifactType, resolveArtifactType } from "@openagentkit/sdk/files";
import type { ArtifactDescriptor } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";

/** 与 SDK 预览判定保持一致。HTML 只在已接入沙箱面板的宿主显示预览。 */
export function canPreviewSessionArtifact(filename: string, contentType?: string, sandboxedHtml = false) {
	const type = resolveArtifactType(contentType, filename, "");
	return previewableArtifactType(type) || (sandboxedHtml && (type === "text/html" || type === "application/xhtml+xml"));
}

/** 会话产物来自 Provider Files API 的 session scope；SSE 事件里的 artifact 仍由 Chat 投影提供。 */
export async function loadSessionArtifacts(
	client: KitClient,
	sessionId: string,
	signal?: AbortSignal,
): Promise<ArtifactDescriptor[]> {
	const response = await client.transport.request<{ data: ArtifactDescriptor[] }>(
		`/api/kit/sessions/${encodeURIComponent(sessionId)}/artifacts`,
		{ signal },
	);
	return response.data;
}

/** 事件产物优先保留更完整的元数据；Files API 补齐历史会话中未随事件回放的产物。 */
export function mergeArtifacts(...groups: ArtifactDescriptor[][]): ArtifactDescriptor[] {
	const merged = new Map<string, ArtifactDescriptor>();
	for (const group of groups) {
		for (const artifact of group) {
			const old = merged.get(artifact.file_id);
			merged.set(
				artifact.file_id,
				old
					? {
							file_id: artifact.file_id,
							filename: artifact.filename ?? old.filename,
							content_type: artifact.content_type ?? old.content_type,
							size: artifact.size ?? old.size,
						}
					: artifact,
			);
		}
	}
	return [...merged.values()];
}

function sameFile(a: ArtifactDescriptor | undefined, b: ArtifactDescriptor) {
	return (
		a === b ||
		(a?.file_id === b.file_id && a.filename === b.filename && a.content_type === b.content_type && a.size === b.size)
	);
}

function sameFiles(a: ArtifactDescriptor[], b: ArtifactDescriptor[]) {
	return a === b || (a.length === b.length && b.every((file, index) => sameFile(a[index], file)));
}

/** SSE 快照可能只更新了消息文本。产物未变时跳过合并，个别文件有变时保留其他行。 */
function createArtifactProjection() {
	let remote: ArtifactDescriptor[] = [];
	let delivered: ArtifactDescriptor[] = [];
	let result: ArtifactDescriptor[] = [];
	return (files: ArtifactDescriptor[], events: ArtifactDescriptor[]) => {
		if (files === remote && sameFiles(delivered, events)) return result;
		remote = files;
		delivered = events;
		const merged = mergeArtifacts(files, events);
		if (sameFiles(result, merged)) return result;
		const previous = new Map(result.map((file) => [file.file_id, file]));
		result = merged.map((file) => {
			const old = previous.get(file.file_id);
			return old && sameFile(old, file) ? old : file;
		});
		return result;
	};
}

/** 与侧栏运行态轮询同量级，避免给 Provider Files API 造成额外压力。 */
export const ARTIFACT_POLL_INTERVAL_MS = 4000;
const BACKGROUND_INTERVAL_MS = 20_000;

/**
 * 回合执行期间的产物补取器。沙箱产出的文件只登记在 Provider Files 的 session 目录、
 * 不进入 SSE 事件流，所以只在「切会话 / 回合结束」取数会让用户等整轮跑完才在面板看到新文件；
 * 执行中按间隔补取才能接近实时。放在框架无关的共享模块里，React 与 Vue 由同一份镜像驱动。
 */
export function createArtifactPoller(refresh: () => void, intervalMs = ARTIFACT_POLL_INTERVAL_MS) {
	let timer: ReturnType<typeof setInterval> | undefined;
	let delay = intervalMs;
	return {
		/** 进入执行态时启动；重复启动不叠加定时器。 */
		start(interval = intervalMs) {
			if (timer && delay === interval) return;
			clearInterval(timer);
			delay = interval;
			timer = setInterval(refresh, delay);
		},
		stop() {
			if (!timer) return;
			clearInterval(timer);
			timer = undefined;
		},
		get running() {
			return timer !== undefined;
		},
	};
}

/** 每个可读会话独立持有取数、轮询和合并状态。切换会话时释放旧实例。 */
export function createSessionArtifacts(client: KitClient, sessionId: string | null) {
	const listeners = new Set<() => void>();
	let state = { files: [] as ArtifactDescriptor[], loading: Boolean(sessionId), error: false };
	const publish = (next: typeof state) => {
		if (next.loading === state.loading && next.error === state.error && sameFiles(state.files, next.files)) return;
		state = next;
		for (const listener of listeners) listener();
	};
	let started = false;
	let running = false;
	let open = true;
	let visible = false;
	let pending: AbortController | undefined;
	let queued = false;
	const poller = createArtifactPoller(() => {
		// 普通定时器跳过慢请求，不能在下一拍取消仍在读取的清单。
		if (!pending) void refresh();
	});
	function finish(owner: AbortController) {
		if (pending !== owner) return;
		pending = undefined;
		if (!queued) return;
		queued = false;
		void refresh();
	}
	async function refresh() {
		if (!started || !sessionId) return;
		if (pending) {
			// 重新展开或回合收尾时若还有早先发出的请求，完成后再补读一次。
			queued = true;
			return;
		}
		const owner = new AbortController();
		pending = owner;
		try {
			const files = await loadSessionArtifacts(client, sessionId, owner.signal);
			if (!owner.signal.aborted) publish({ files, loading: false, error: false });
		} catch {
			// 首拉失败可单独重试，后台刷新失败不清空上次的可用清单。
			if (!owner.signal.aborted && state.loading) publish({ ...state, loading: false, error: true });
		} finally {
			finish(owner);
		}
	}
	function setActivity(nextRunning: boolean, nextOpen: boolean) {
		const shown = nextOpen && (typeof document === "undefined" || document.visibilityState !== "hidden");
		const reload = (running && !nextRunning) || (!visible && shown);
		running = nextRunning;
		open = nextOpen;
		visible = shown;
		if (!started) return;
		if (running) poller.start(visible ? ARTIFACT_POLL_INTERVAL_MS : BACKGROUND_INTERVAL_MS);
		else poller.stop();
		if (reload) void refresh();
	}
	const visibilityChanged = () => setActivity(running, open);
	return {
		getSnapshot: () => state,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		project: createArtifactProjection(),
		setActivity,
		retry() {
			if (!started || !state.error) return;
			publish({ ...state, loading: true, error: false });
			if (!pending) void refresh();
		},
		start() {
			if (!sessionId) return;
			visibilityChanged();
			started = true;
			if (typeof document !== "undefined") document.addEventListener("visibilitychange", visibilityChanged);
			if (running) poller.start(visible ? ARTIFACT_POLL_INTERVAL_MS : BACKGROUND_INTERVAL_MS);
			void refresh();
			return () => {
				started = false;
				if (typeof document !== "undefined") document.removeEventListener("visibilitychange", visibilityChanged);
				poller.stop();
				pending?.abort();
				pending = undefined;
				queued = false;
			};
		},
	};
}
