import { previewableArtifactType, resolveArtifactType } from "@openagentkit/sdk/files";
import { computed, defineComponent, h, type InjectionKey, inject, type PropType, provide } from "vue";
import { FileTypeIcon, type FileTypeIconName } from "../file-icons/index.ts";
import { PreviewIcon } from "../icons/index.ts";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import artifactCardStrings, { type ArtifactCardStrings } from "./strings.ts";

export { type ArtifactCardStrings, artifactCardStrings };

type ArtifactPreviewCheck = (filename: string, contentType?: string) => boolean;
const artifactPreviewKey: InjectionKey<ArtifactPreviewCheck> = Symbol("artifact-preview");
const defaultPreview: ArtifactPreviewCheck = () => true;

/** 由宿主决定哪些产物可预览。未配置时由 onOpen 决定入口是否显示。 */
export const ArtifactPreviewProvider = defineComponent({
	name: "ArtifactPreviewProvider",
	props: { canPreview: { type: Function as PropType<ArtifactPreviewCheck>, required: true } },
	setup(props, { slots }) {
		provide(artifactPreviewKey, (filename, contentType) => props.canPreview(filename, contentType));
		return () => slots.default?.();
	},
});

export function useArtifactPreview() {
	return inject(artifactPreviewKey, defaultPreview);
}

// 扩展名 → 彩色图标别名表：与 React 版 file-card 的 EXT_FILE_ICONS 逐字对齐。
const EXT_FILE_ICONS: Record<string, FileTypeIconName> = {
	"7z": "zip",
	avif: "img",
	bmp: "img",
	cjs: "js",
	css: "css",
	csv: "xls",
	doc: "doc",
	docx: "docx",
	flac: "audio",
	gif: "img",
	go: "go",
	gz: "zip",
	jpeg: "img",
	jpg: "img",
	js: "js",
	json: "json",
	key: "key",
	m4a: "audio",
	md: "md",
	mjs: "js",
	mkv: "video",
	mov: "video",
	mp3: "audio",
	mp4: "video",
	ogg: "audio",
	pdf: "pdf",
	pem: "key",
	png: "img",
	ppt: "ppt",
	pptx: "pptx",
	py: "py",
	rar: "zip",
	sql: "sql",
	svg: "img",
	tar: "zip",
	ts: "ts",
	tsx: "ts",
	txt: "txt",
	url: "url",
	webm: "video",
	webp: "img",
	xls: "xls",
	xlsx: "xlsx",
	xml: "xml",
	yaml: "yaml",
	yml: "yaml",
	zip: "zip",
};

/** 彩色文件类型判定：MIME 优先，其次扩展名（含常见别名）；无匹配回落 file 兜底图标。 */
export function fileIconType(name: string, type = ""): FileTypeIconName | undefined {
	if (type.startsWith("image/")) return "img";
	if (type.startsWith("audio/")) return "audio";
	if (type.startsWith("video/")) return "video";
	if (type === "application/pdf") return "pdf";
	const extension = name.includes(".") ? (name.split(".").pop()?.toLowerCase() ?? "") : "";
	return EXT_FILE_ICONS[extension];
}

function typeLabel(type: string | undefined, strings: ArtifactCardStrings): string | undefined {
	if (!type) return undefined;
	if (type === "text/csv") return strings.types.spreadsheet;
	if (type.startsWith("image/")) return strings.types.image;
	if (type.startsWith("audio/")) return strings.types.audio;
	if (type.startsWith("video/")) return strings.types.video;
	if (type === "application/pdf") return "PDF";
	if (type.startsWith("text/")) return strings.types.text;
	if (/^application\/(x-)?(zip|tar|gzip|rar|7z)/.test(type)) return strings.types.archive;
	if (
		type.startsWith("application/vnd.ms-excel") ||
		type.startsWith("application/vnd.openxmlformats-officedocument.spreadsheetml")
	) {
		return strings.types.spreadsheet;
	}
	return undefined;
}

/** 宿主预览通道能否承接该产物：图片/音视频/PDF/纯文本走新窗口，HTML 走沙箱面板；
 * PPTX 等其余类型只能下载，不提供预览入口。 */
export function canPreviewArtifact(filename: string, contentType?: string): boolean {
	const resolvedType = resolveArtifactType(contentType, filename, "");
	return (
		resolvedType === "text/html" || resolvedType === "application/xhtml+xml" || previewableArtifactType(resolvedType)
	);
}

/** 会话产物卡（设计稿 322:22094）：图标块 + 文件名 + 预览/下载图标 + 类型 meta，宽度随内容自适应。 */
export const ArtifactCard = defineComponent({
	name: "ArtifactCard",
	props: {
		filename: { type: String, required: true },
		contentType: { type: String, default: undefined },
		onOpen: { type: Function, default: undefined },
		onDownload: { type: Function, default: undefined },
		className: { type: String, default: undefined },
		strings: { type: Object as () => Partial<ArtifactCardStrings>, default: undefined },
	},
	setup(props) {
		const canPreview = useArtifactPreview();
		const strings = computed(() => resolveStrings(artifactCardStrings, useKitLocale(), props.strings));
		const typeText = computed(() => typeLabel(props.contentType, strings.value));
		const fileType = computed(() => fileIconType(props.filename, props.contentType));
		const openable = computed(
			() =>
				Boolean(props.onOpen) &&
				canPreview(props.filename, props.contentType) &&
				canPreviewArtifact(props.filename, props.contentType),
		);
		const iconActionClass =
			"grid size-7 shrink-0 cursor-pointer place-items-center rounded-[var(--kit-radius-xs)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none enabled:hover:bg-[var(--kit-nav-active)] enabled:hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";
		return () =>
			h(
				"div",
				{
					class: `my-2 flex w-fit max-w-full min-w-0 items-center gap-4 rounded-[var(--kit-radius)] border border-[var(--kit-border)] [background:var(--kit-artifact-bg)] px-5 py-4 ${props.className ?? ""}`,
				},
				[
					h(
						"span",
						{
							"aria-hidden": "true",
							class:
								"grid size-12 shrink-0 place-items-center rounded-[var(--kit-radius-sm)] bg-[var(--kit-artifact-icon-bg)]",
						},
						h(FileTypeIcon, { type: fileType.value ?? "file", size: 24 }),
					),
					h("div", { class: "flex min-w-0 flex-col gap-1" }, [
						h("div", { class: "flex min-w-0 items-center gap-2" }, [
							openable.value
								? h(
										"button",
										{
											type: "button",
											"aria-label": format(strings.value.open, { name: props.filename }),
											title: props.filename,
											onClick: () => props.onOpen?.(),
											class:
												"min-w-0 cursor-pointer truncate rounded-[var(--kit-radius-xs)] text-left text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] font-medium text-[var(--kit-fg)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none enabled:hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]",
										},
										props.filename,
									)
								: h(
										"span",
										{
											class:
												"min-w-0 truncate text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] font-medium text-[var(--kit-fg)]",
											title: props.filename,
										},
										props.filename,
									),
							openable.value
								? h(
										"button",
										{
											type: "button",
											"aria-label": format(strings.value.open, { name: props.filename }),
											title: format(strings.value.open, { name: props.filename }),
											onClick: () => props.onOpen?.(),
											class: iconActionClass,
										},
										h(PreviewIcon, { size: 14 }),
									)
								: null,
							props.onDownload
								? h(
										"button",
										{
											type: "button",
											"aria-label": format(strings.value.downloadAria, { name: props.filename }),
											title: strings.value.download,
											onClick: () => props.onDownload?.(),
											class: iconActionClass,
										},
										h(
											"svg",
											{
												"aria-hidden": "true",
												viewBox: "0 0 24 24",
												fill: "none",
												stroke: "currentColor",
												"stroke-width": "1.5",
												"stroke-linecap": "round",
												"stroke-linejoin": "round",
												class: "size-3.5",
											},
											[h("path", { d: "M12 4v12m0 0 5-5m-5 5-5-5M5 20h14" })],
										),
									)
								: null,
						]),
						typeText.value
							? h(
									"div",
									{
										class:
											"text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)]",
									},
									typeText.value,
								)
							: null,
					]),
				],
			);
	},
});
