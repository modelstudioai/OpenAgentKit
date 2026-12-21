import { useCallback, useMemo, useRef, useState } from "react";
import { type HostCapabilities, type HtmlPreviewHost, saveBlobInBrowser } from "../../lib/host.ts";

/** HTML 沙箱预览面板的挂载状态：session 是快速连点的守卫令牌，blob 到达前面板显示加载态。 */
export type HtmlPreviewState = { session: object; filename: string; blob: Blob | null };

export interface HtmlPreviewController {
	host: HtmlPreviewHost;
	state: HtmlPreviewState | null;
	fullscreen: boolean;
	toggleFullscreen(): void;
	close(): void;
	save(input: { filename: string; blob: Blob }): Promise<boolean>;
	copy(text: string): Promise<boolean>;
}

/** HTML 沙箱预览的宿主侧控制器：SDK 预约窗口时同步打开面板壳，下载完成的 blob 经 show 投递；
 * 连点不同产物时旧目标的迟到投递按会话令牌丢弃，用户关闭后的 show 返回 false 回退下载。
 * 保存与复制走宿主能力（壳注入优先），保存以浏览器下载兜底。 */
export function useHtmlPreviewController(host: HostCapabilities): HtmlPreviewController {
	const [state, setState] = useState<HtmlPreviewState | null>(null);
	const [fullscreen, setFullscreen] = useState(false);
	const sessionRef = useRef<object | null>(null);
	const previewHost = useMemo<HtmlPreviewHost>(
		() => ({
			open({ filename }) {
				const session: object = {};
				sessionRef.current = session;
				setState({ session, filename, blob: null });
				return {
					show(blob) {
						if (sessionRef.current !== session) return false;
						setState((prev) => (prev?.session === session ? { ...prev, blob } : prev));
						return true;
					},
					close() {
						if (sessionRef.current === session) sessionRef.current = null;
						setState((prev) => (prev?.session === session ? null : prev));
					},
				};
			},
		}),
		[],
	);
	const close = useCallback(() => {
		sessionRef.current = null;
		setState(null);
		setFullscreen(false);
	}, []);
	const save = useCallback(
		async (input: { filename: string; blob: Blob }) =>
			Boolean(await host.saveFile?.(input)) || Boolean(await saveBlobInBrowser(input)),
		[host],
	);
	const copy = useCallback(async (text: string) => Boolean(await host.copyText?.(text)), [host]);
	const toggleFullscreen = useCallback(() => setFullscreen((value) => !value), []);
	return { host: previewHost, state, fullscreen, toggleFullscreen, close, save, copy };
}
