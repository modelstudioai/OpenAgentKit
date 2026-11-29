import { computed, defineComponent, h } from "vue";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import artifactCardStrings, { type ArtifactCardStrings } from "./strings.ts";

export { type ArtifactCardStrings, artifactCardStrings };

// file-card 的纯函数镜像：Vue 端无 file-card 组件，判定逻辑与 React 版逐字对齐。
function fileIcon(name: string, type = ""): string {
	const extension = name.includes(".") ? (name.split(".").pop()?.toUpperCase() ?? "") : "";
	if (type.startsWith("image/") || ["PNG", "JPG", "JPEG", "GIF", "WEBP", "SVG"].includes(extension)) return "IMG";
	if (type.startsWith("audio/")) return "AUD";
	if (type.startsWith("video/")) return "VID";
	if (type === "application/pdf" || extension === "PDF") return "PDF";
	if (["ZIP", "GZ", "TAR", "RAR", "7Z"].includes(extension)) return "ZIP";
	if (["XLS", "XLSX", "CSV"].includes(extension)) return "XLS";
	return extension.slice(0, 4) || "FILE";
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

/** 会话产物卡（设计稿 322:22094）：图标块 + 文件名/下载 + 类型 meta，宽度随内容自适应。 */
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
		const strings = computed(() => resolveStrings(artifactCardStrings, useKitLocale(), props.strings));
		const typeText = computed(() => typeLabel(props.contentType, strings.value));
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
								"grid size-12 shrink-0 place-items-center rounded-[var(--kit-radius-sm)] bg-[var(--kit-artifact-icon-bg)] text-[length:var(--kit-text-caption)] font-semibold text-[var(--kit-fg-muted)]",
						},
						fileIcon(props.filename, props.contentType),
					),
					h("div", { class: "flex min-w-0 flex-col gap-1" }, [
						h("div", { class: "flex min-w-0 items-center gap-2" }, [
							props.onOpen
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
							props.onDownload
								? h(
										"button",
										{
											type: "button",
											"aria-label": format(strings.value.downloadAria, { name: props.filename }),
											onClick: () => props.onDownload?.(),
											class:
												"inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-[var(--kit-radius-xs)] text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none enabled:hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]",
										},
										[
											strings.value.download,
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
										],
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
