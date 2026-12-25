import { computed, defineComponent, h, nextTick, onMounted, onUnmounted, onUpdated, type PropType, ref } from "vue";
import { FileTypeIcon, type FileTypeIconName } from "../file-icons/index.ts";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import attachmentsStrings, { type AttachmentsStrings } from "./strings.ts";

export { type AttachmentsStrings, attachmentsStrings };

export interface AttachmentItem {
	uid: string;
	name: string;
	size?: number;
	type?: string;
	status?: "uploading" | "done" | "error";
	percent?: number;
	thumbUrl?: string;
	description?: string;
}

export interface AttachmentsPlaceholder {
	title?: string;
	description?: string;
}

/** 扩展名 → 彩色图标别名表：与 React 版 file-card 的 fileIconType 同表镜像。 */
const EXT_FILE_ICONS: Record<string, FileTypeIconName | undefined> = {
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

/** MIME 友好判定：MIME 优先，其次扩展名；无匹配回落 file 兜底图标。 */
function fileIconType(name: string, type?: string): FileTypeIconName {
	if (type?.startsWith("image/")) return "img";
	if (type?.startsWith("audio/")) return "audio";
	if (type?.startsWith("video/")) return "video";
	if (type === "application/pdf") return "pdf";
	const extension = name.includes(".") ? (name.split(".").pop()?.toLowerCase() ?? "") : "";
	return EXT_FILE_ICONS[extension] ?? "file";
}

/** 移除退场时长：与 --kit-animate-attachment-out 的 220ms 对齐。 */
const EXIT_DURATION_MS = 220;

export const AttachmentFileCard = defineComponent({
	name: "AttachmentFileCard",
	props: {
		item: { type: Object as () => AttachmentItem, required: true },
		onRemove: { type: Function as PropType<(item: AttachmentItem) => void>, default: undefined },
		onRetry: { type: Function as PropType<() => void>, default: undefined },
		disabled: { type: Boolean, default: false },
		exiting: { type: Boolean, default: false },
		className: { type: String, default: undefined },
		strings: { type: Object as () => Partial<AttachmentsStrings>, default: undefined },
	},
	setup(props) {
		const strings = computed(() => resolveStrings(attachmentsStrings, useKitLocale(), props.strings));
		const iconType = computed(() => fileIconType(props.item.name, props.item.type));
		const extension = computed(() =>
			props.item.name.includes(".") ? (props.item.name.split(".").pop()?.toUpperCase() ?? "") : "",
		);
		const percentText = computed(() =>
			props.item.percent === undefined
				? strings.value.uploading
				: format(strings.value.uploadingPercent, { percent: Math.round(props.item.percent) }),
		);
		// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 卡片状态与说明按展示顺序平铺，拆分反而割裂阅读顺序
		return () => {
			const item = props.item;
			const suffix = item.name.match(/.(\.[a-z0-9]{1,10})$/i)?.[1];
			const uploading = item.status === "uploading";
			const failed = item.status === "error";
			const removable = Boolean(props.onRemove) && !uploading && !props.disabled;
			const retryable = failed && Boolean(props.onRetry) && !props.disabled;
			const media = Boolean(item.thumbUrl);
			const removeButton = removable
				? h(
						"button",
						{
							type: "button",
							"aria-label": format(strings.value.removeAria, { name: item.name }),
							onClick: () => props.onRemove?.(item),
							class: `${media ? "absolute top-1.5 right-1.5 z-[1]" : "ml-auto"} grid size-4 shrink-0 place-items-center rounded-full bg-[var(--kit-mask)] text-white transition-[background-color,transform] duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-mask-strong)] active:scale-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]`,
						},
						[
							h("svg", { "aria-hidden": "true", viewBox: "0 0 24 24", fill: "none", class: "size-3" }, [
								h("path", {
									d: "m6 6 12 12M18 6 6 18",
									stroke: "currentColor",
									"stroke-width": "2",
									"stroke-linecap": "round",
								}),
							]),
						],
					)
				: null;
			const sheenOverlay = uploading
				? h(
						"div",
						{
							role: "status",
							"aria-label": percentText.value,
							class: "absolute inset-0 overflow-hidden rounded-[inherit]",
						},
						[
							h("div", {
								"aria-hidden": "true",
								class: "absolute inset-0 bg-[var(--kit-upload-sheen-base)] bg-[image:var(--kit-upload-sheen)]",
							}),
							h("div", {
								"aria-hidden": "true",
								class: "absolute inset-y-0 w-1/2 bg-[image:var(--kit-sheen-band)] [animation:var(--kit-animate-sheen)]",
							}),
							h(
								"span",
								{
									class:
										"absolute inset-0 grid place-items-center text-[length:var(--kit-text-label)] leading-[1.538] text-[var(--kit-fg)] [font-variant-numeric:tabular-nums]",
								},
								percentText.value,
							),
						],
					)
				: null;
			return h(
				"div",
				{
					class: `relative flex shrink-0 items-center overflow-hidden rounded-[var(--kit-radius-card)] border border-[var(--kit-border)] bg-[var(--kit-surface)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] ${
						media
							? "h-[68px] w-[60px]"
							: "h-[68px] min-w-[183px] max-w-[280px] gap-3 py-1.5 pr-1.5 pl-2 hover:bg-[var(--kit-fill-faint)]"
					} ${props.disabled ? "opacity-50" : ""} ${props.exiting ? "[animation:var(--kit-animate-attachment-out)]" : ""} ${props.className ?? ""}`,
				},
				[
					media
						? h("img", {
								src: item.thumbUrl,
								alt: "",
								class: "absolute inset-0 h-full w-full rounded-[inherit] object-cover",
							})
						: [
								failed
									? retryable
										? h(
												"button",
												{
													type: "button",
													"aria-label": format(strings.value.retryAria, { name: item.name }),
													onClick: () => props.onRetry?.(),
													class:
														"group relative grid size-10 shrink-0 place-items-center rounded-[var(--kit-radius-icon-sm)] bg-[var(--kit-fill-faint)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]",
												},
												[
													h("span", { class: "grid place-items-center opacity-60" }, [
														h(FileTypeIcon, { type: iconType.value, size: 24 }),
													]),
													h(
														"span",
														{
															class:
																"absolute inset-0 grid place-items-center rounded-[inherit] bg-[var(--kit-mask-strong)] opacity-0 transition-opacity duration-[var(--kit-duration-fast)] group-hover:opacity-100 group-focus-visible:opacity-100",
														},
														[
															h(
																"svg",
																{
																	"aria-hidden": "true",
																	viewBox: "0 0 24 24",
																	fill: "none",
																	class: "size-4 text-white",
																},
																[
																	h("path", {
																		d: "M20 12a8 8 0 1 1-2.34-5.66M20 4v4h-4",
																		stroke: "currentColor",
																		"stroke-width": "1.5",
																		"stroke-linecap": "round",
																		"stroke-linejoin": "round",
																	}),
																],
															),
														],
													),
												],
											)
										: h(
												"span",
												{
													class:
														"grid size-10 shrink-0 place-items-center rounded-[var(--kit-radius-icon-sm)] bg-[var(--kit-fill-faint)]",
												},
												[
													h("span", { class: "grid place-items-center opacity-60" }, [
														h(FileTypeIcon, { type: iconType.value, size: 24 }),
													]),
												],
											)
									: h(
											"span",
											{
												class:
													"grid size-[52px] shrink-0 place-items-center rounded-[var(--kit-radius-icon-sm)] bg-[var(--kit-fill-faint)]",
											},
											[h(FileTypeIcon, { type: iconType.value, size: 32 })],
										),
								h("div", { class: `flex min-w-0 flex-1 flex-col gap-1 ${uploading ? "invisible" : ""}` }, [
									h(
										"span",
										{
											title: item.name,
											class:
												"min-w-0 truncate text-[length:var(--kit-text-base)] font-medium leading-[1.571] text-[var(--kit-fg)]",
										},
										suffix
											? h("span", { class: "flex min-w-0" }, [
													h("span", { class: "truncate" }, item.name.slice(0, -suffix.length)),
													h("span", { class: "max-w-full shrink-0 truncate" }, suffix),
												])
											: item.name,
									),
									failed
										? h(
												"span",
												{
													class:
														"min-w-0 truncate text-[length:var(--kit-text-label)] leading-[1.538] text-[var(--kit-danger)]",
												},
												item.description || strings.value.uploadFailed,
											)
										: h(
												"span",
												{
													class:
														"min-w-0 truncate text-[length:var(--kit-text-label)] leading-[1.538] text-[var(--kit-fg-muted)]",
												},
												item.description || extension.value,
											),
								]),
							],
					removeButton,
					sheenOverlay,
				].flat(),
			);
		};
	},
});

/** 附件选择与展示：上传、扫描和发送提交由调用方持有。 */
export const Attachments = defineComponent({
	name: "Attachments",
	props: {
		items: { type: Array as () => AttachmentItem[], default: () => [] },
		onSelectFiles: { type: Function as PropType<(files: File[]) => void>, default: undefined },
		onPick: { type: Function as PropType<() => void>, default: undefined },
		onRemove: { type: Function as PropType<(item: AttachmentItem) => void>, default: undefined },
		onRetry: { type: Function as PropType<() => void>, default: undefined },
		accept: { type: String, default: undefined },
		multiple: { type: Boolean, default: true },
		maxCount: { type: Number, default: undefined },
		disabled: { type: Boolean, default: false },
		overflow: { type: String as () => "wrap" | "scrollX" | "scrollY", default: "wrap" },
		placeholder: {
			type: [Object, Function] as PropType<
				AttachmentsPlaceholder | ((type: "inline" | "drop") => AttachmentsPlaceholder)
			>,
			default: undefined,
		},
		className: { type: String, default: undefined },
		strings: { type: Object as () => Partial<AttachmentsStrings>, default: undefined },
	},
	setup(props, { expose }) {
		const strings = computed(() => resolveStrings(attachmentsStrings, useKitLocale(), props.strings));
		const root = ref<HTMLDivElement | null>(null);
		const input = ref<HTMLInputElement | null>(null);
		const list = ref<HTMLDivElement | null>(null);
		const dragging = ref(false);
		const exiting = ref(new Set<string>());
		const scrollable = ref(false);
		let depth = 0;
		const exitTimers = new Set<ReturnType<typeof setTimeout>>();
		const remaining = computed(() =>
			props.maxCount === undefined ? 99 : Math.max(0, props.maxCount - props.items.length),
		);
		const accepting = computed(
			() => !props.disabled && remaining.value > 0 && Boolean(props.onPick || props.onSelectFiles),
		);
		const placeholder = (type: "inline" | "drop"): AttachmentsPlaceholder => {
			const custom = typeof props.placeholder === "function" ? props.placeholder(type) : props.placeholder;
			if (custom) return custom;
			return type === "inline"
				? { title: strings.value.inlineTitle, description: strings.value.inlineDescription }
				: { title: strings.value.dropTitle };
		};
		const select = () => {
			if (!accepting.value) return;
			if (props.onPick) props.onPick();
			else input.value?.click();
		};
		const receive = (files: File[]) => {
			if (!accepting.value) return;
			const picked = files.slice(0, props.multiple ? remaining.value : Math.min(1, remaining.value));
			if (picked.length > 0) props.onSelectFiles?.(picked);
		};
		// 移除先走 220ms 退场动画再交还调用方，退场中的条目不再响应点击。
		const handleRemove = (item: AttachmentItem) => {
			if (exiting.value.has(item.uid)) return;
			const next = new Set(exiting.value);
			next.add(item.uid);
			exiting.value = next;
			const timer = setTimeout(() => {
				exitTimers.delete(timer);
				const rest = new Set(exiting.value);
				rest.delete(item.uid);
				exiting.value = rest;
				props.onRemove?.(item);
			}, EXIT_DURATION_MS);
			exitTimers.add(timer);
		};
		const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;
		const onDragEnter = (event: DragEvent) => {
			if (!hasFiles(event) || !accepting.value) return;
			depth += 1;
			dragging.value = true;
		};
		const onDragOver = (event: DragEvent) => {
			if (hasFiles(event) && accepting.value) event.preventDefault();
		};
		const onDragLeave = () => {
			depth = Math.max(0, depth - 1);
			if (depth === 0) dragging.value = false;
		};
		const onDrop = (event: DragEvent) => {
			if (!hasFiles(event) || !accepting.value) return;
			event.preventDefault();
			depth = 0;
			dragging.value = false;
			receive(Array.from(event.dataTransfer?.files ?? []));
		};
		// 横向溢出时按 BailianBox 形态补两侧渐隐；可滚动状态随内容与视口宽度变化重算。
		const updateScrollable = () => {
			const element = list.value;
			if (!element || props.overflow !== "scrollX") return;
			scrollable.value = element.scrollWidth > element.clientWidth + 4;
		};
		onMounted(() => {
			const element = root.value;
			if (!element) return;
			element.addEventListener("dragenter", onDragEnter);
			element.addEventListener("dragover", onDragOver);
			element.addEventListener("dragleave", onDragLeave);
			element.addEventListener("drop", onDrop);
		});
		// 可滚动判定放到 DOM 更新后：列表节点随 items 分支挂载，渲染期 ref 尚未就位。
		onUpdated(() => {
			nextTick(updateScrollable);
		});
		onUnmounted(() => {
			const element = root.value;
			if (element) {
				element.removeEventListener("dragenter", onDragEnter);
				element.removeEventListener("dragover", onDragOver);
				element.removeEventListener("dragleave", onDragLeave);
				element.removeEventListener("drop", onDrop);
			}
			for (const timer of exitTimers) clearTimeout(timer);
		});
		expose({ select, nativeElement: root });

		// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 空态、列表、拖放覆盖层按状态平铺，拆分反而割裂阅读顺序
		return () => {
			const inline = placeholder("inline");
			return h(
				"div",
				{ ref: root, class: `relative min-w-0 ${props.className ?? ""}` },
				[
					props.onPick
						? null
						: h("input", {
								ref: input,
								type: "file",
								hidden: true,
								tabIndex: -1,
								accept: props.accept,
								multiple: props.multiple,
								onChange: (event: Event) => {
									const target = event.target as HTMLInputElement;
									const files = Array.from(target.files ?? []);
									target.value = "";
									receive(files);
								},
							}),
					props.items.length === 0
						? h(
								"button",
								{
									type: "button",
									disabled: !accepting.value,
									onClick: select,
									class:
										"flex w-full flex-col items-center gap-1 rounded-[var(--kit-radius-sm)] border border-dashed border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] px-4 py-5 text-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] enabled:hover:border-[var(--kit-accent)] disabled:cursor-not-allowed disabled:opacity-50",
								},
								[
									inline.title
										? h(
												"span",
												{ class: "text-[length:var(--kit-text-label)] font-medium text-[var(--kit-fg)]" },
												inline.title,
											)
										: null,
									inline.description
										? h(
												"span",
												{ class: "text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]" },
												inline.description,
											)
										: null,
								],
							)
						: [
								props.overflow === "scrollX" && scrollable.value
									? [
											h("div", {
												"aria-hidden": "true",
												class:
													"pointer-events-none absolute inset-y-0 left-0 z-[1] w-[52px] bg-gradient-to-r from-[var(--kit-surface)] to-transparent",
											}),
											h("div", {
												"aria-hidden": "true",
												class:
													"pointer-events-none absolute inset-y-0 right-0 z-[1] w-[52px] bg-gradient-to-l from-[var(--kit-surface)] to-transparent",
											}),
										]
									: null,
								h(
									"div",
									{
										ref: list,
										class: `flex min-w-0 gap-3 ${props.overflow === "scrollX" ? "overflow-x-auto overscroll-x-contain p-1" : "flex-wrap"} ${props.overflow === "scrollY" ? "max-h-40 overflow-y-auto" : ""}`,
										onScroll: updateScrollable,
									},
									[
										...props.items.map((item) =>
											h(AttachmentFileCard, {
												key: item.uid,
												item,
												onRemove: props.onRemove ? handleRemove : undefined,
												onRetry: props.onRetry,
												disabled: props.disabled,
												exiting: exiting.value.has(item.uid),
											}),
										),
										accepting.value
											? h(
													"button",
													{
														type: "button",
														"aria-label": strings.value.addFile,
														onClick: select,
														class:
															"grid w-14 shrink-0 place-items-center rounded-[var(--kit-radius-card)] border border-dashed border-[var(--kit-border)] text-[length:var(--kit-text-title)] text-[var(--kit-fg-muted)] hover:border-[var(--kit-accent)] hover:text-[var(--kit-accent)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)]",
													},
													"＋",
												)
											: null,
									],
								),
							],
					dragging.value
						? h(
								"div",
								{
									class:
										"pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 rounded-[inherit] border-2 border-dashed border-[var(--kit-accent)] bg-[var(--kit-surface)]/90",
								},
								[h("span", { class: "text-[length:var(--kit-text-label)] font-medium" }, placeholder("drop").title)],
							)
						: null,
				].flat(),
			);
		};
	},
});
