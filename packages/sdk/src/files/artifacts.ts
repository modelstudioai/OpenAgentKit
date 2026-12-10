import type { ArtifactDescriptor } from "../protocol/index.ts";
import type { KitClient } from "../providers/kit/client.ts";
import { createObservable } from "../state.ts";
import {
	DANGEROUS_PREVIEW_TYPES,
	HTML_PREVIEW_TYPES,
	previewableArtifactType,
	previewBlobOf,
	resolveArtifactType,
} from "./artifact-types.ts";

export interface ArtifactPreviewTarget {
	show(blob: Blob): boolean | Promise<boolean>;
	close(): void;
}
export interface ArtifactHost {
	/** Reserve synchronously during the user's gesture. Browser/desktop implementations stay in the host. */
	reservePreview?: () => ArtifactPreviewTarget | null;
	/** HTML 文档的沙箱预览窗口：宿主保证在 opaque origin 的沙箱框架内渲染（srcdoc + 不含
	 * allow-same-origin 的 sandbox），SDK 不代渲染不可信 HTML；宿主未提供时 HTML 点开直接下载。 */
	reserveSandboxedPreview?: (input: { filename: string }) => ArtifactPreviewTarget | null;
	save?: (input: { filename: string; blob: Blob }) => Promise<boolean>;
	fallbackSave: (input: { filename: string; blob: Blob }) => Promise<boolean>;
}
export interface ArtifactActionInput {
	sessionId?: string;
	artifacts?: ArtifactDescriptor[];
	contentType?: string;
}
/** 已预约的预览窗口及通道：html 通道只收 HTML 文档，其余走新窗口惰性类型白名单。 */
type ReservedPreview = { target: ArtifactPreviewTarget; html: boolean } | null;
function artifactFilename(fileId: string, response: Response, options: ArtifactActionInput): string {
	return (
		options.artifacts?.find((file) => file.file_id === fileId)?.filename ??
		response.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ??
		fileId
	);
}
async function showPreview(reserved: NonNullable<ReservedPreview>, blob: Blob, type: string, signal: AbortSignal) {
	if (reserved.html ? !HTML_PREVIEW_TYPES.has(type) : !previewableArtifactType(type)) return false;
	const converted = await previewBlobOf(blob, type);
	signal.throwIfAborted();
	return reserved.target.show(converted);
}
export function createArtifactActions(client: KitClient, host: ArtifactHost) {
	const store = createObservable({ pending: 0, error: null as string | null });
	const active = new Set<AbortController>();
	async function save(filename: string, blob: Blob) {
		if (!(await host.save?.({ filename, blob })) && !(await host.fallbackSave({ filename, blob })))
			throw new Error("当前宿主无法保存文件");
	}
	/** 预览窗口必须在用户手势内同步预约（异步 window.open 会被弹窗拦截）。预约通道只依
	 * 声明类型与文件名扩展判定：HTML 文档走宿主沙箱通道（缺省直接下载），其余危险类型
	 * 不预约，惰性类型走新窗口。 */
	const reservePreview = (preview: boolean, fileId: string, options: ArtifactActionInput): ReservedPreview => {
		if (!preview) return null;
		const filename = options.artifacts?.find((file) => file.file_id === fileId)?.filename ?? "";
		const type = resolveArtifactType(options.contentType, filename, "");
		if (HTML_PREVIEW_TYPES.has(type)) {
			const target = host.reserveSandboxedPreview?.({ filename });
			return target ? { target, html: true } : null;
		}
		if (DANGEROUS_PREVIEW_TYPES.has(type)) return null;
		const target = host.reservePreview?.();
		return target ? { target, html: false } : null;
	};
	const recordError = (error: unknown) =>
		store.set({ pending: active.size, error: error instanceof Error ? error.message : "文件读取失败，请重试" });
	async function run(fileId: string, options: ArtifactActionInput = {}, preview = false) {
		const owner = new AbortController();
		active.add(owner);
		const reserved = reservePreview(preview, fileId, options);
		store.set({ pending: active.size, error: null });
		try {
			const response = await client.downloadFile(fileId, { sessionId: options.sessionId, signal: owner.signal });
			const blob = await response.blob();
			owner.signal.throwIfAborted();
			const filename = artifactFilename(fileId, response, options);
			const type = resolveArtifactType(options.contentType, filename, response.headers.get("content-type") ?? "");
			if (reserved && (await showPreview(reserved, blob, type, owner.signal))) return;
			reserved?.target.close();
			owner.signal.throwIfAborted();
			await save(filename, blob);
		} catch (error) {
			reserved?.target.close();
			if (!owner.signal.aborted) recordError(error);
			throw error;
		} finally {
			active.delete(owner);
			if (!owner.signal.aborted) store.set({ ...store.getSnapshot(), pending: active.size });
		}
	}
	return {
		...store,
		download: (fileId: string, options?: Parameters<typeof run>[1]) => run(fileId, options),
		open: (fileId: string, options?: Parameters<typeof run>[1]) => run(fileId, options, true),
		dispose() {
			for (const owner of active) owner.abort();
			active.clear();
		},
	};
}
