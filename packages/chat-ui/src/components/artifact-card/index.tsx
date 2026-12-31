import { previewableArtifactType, resolveArtifactType } from "@openagentkit/sdk/files";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { fileIconType, typeLabel } from "../file-card/index.tsx";
import { FileTypeIcon } from "../file-icons/index.tsx";
import { PreviewIcon } from "../icons/index.tsx";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { Tooltip } from "../tooltip/index.tsx";
import artifactCardStrings, { type ArtifactCardStrings } from "./strings.ts";

const ArtifactPreviewContext = createContext<(filename: string, contentType?: string) => boolean>(() => true);

/** 由宿主决定哪些产物可预览。未配置时由 onOpen 决定入口是否显示。 */
export function ArtifactPreviewProvider({
	canPreview,
	children,
}: {
	canPreview: (filename: string, contentType?: string) => boolean;
	children: ReactNode;
}) {
	return <ArtifactPreviewContext.Provider value={canPreview}>{children}</ArtifactPreviewContext.Provider>;
}

export function useArtifactPreview() {
	return useContext(ArtifactPreviewContext);
}

/** 宿主预览通道能否承接该产物：图片/音视频/PDF/纯文本走新窗口，HTML 走业务侧沙箱面板；
 * PPTX 等其余类型只能下载，不提供预览入口（否则「预览」会退化成隐式下载）。 */
export function canPreviewArtifact(filename: string, contentType?: string): boolean {
	const resolvedType = resolveArtifactType(contentType, filename, "");
	return (
		resolvedType === "text/html" || resolvedType === "application/xhtml+xml" || previewableArtifactType(resolvedType)
	);
}

/** 产物体积：0 字节仍是有效值；未知或非法值不展示，避免用占位词污染 meta。 */
function formatFileSize(size?: number): string | undefined {
	if (size == null || !Number.isFinite(size) || size < 0) return undefined;
	const units = ["B", "KB", "MB", "GB", "TB"];
	let value = size;
	let unitIndex = 0;
	while (value >= 1024 && unitIndex < units.length - 1) {
		value /= 1024;
		unitIndex += 1;
	}
	let rounded = Number(value.toFixed(unitIndex === 0 || value >= 10 ? 0 : 1));
	if (rounded >= 1024 && unitIndex < units.length - 1) {
		rounded = 1;
		unitIndex += 1;
	}
	return `${rounded} ${units[unitIndex]}`;
}

/** 会话产物卡（设计稿 322:22094）：图标块 + 文件名 + 预览/下载图标 + 类型/体积 meta，宽度随内容自适应。 */
export function ArtifactCard({
	filename,
	contentType,
	size,
	onOpen,
	onDownload,
	className,
	strings: stringsOverride,
}: {
	filename: string;
	contentType?: string;
	size?: number;
	onOpen?: () => void;
	onDownload?: () => void;
	className?: string;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<ArtifactCardStrings>;
}) {
	const strings = resolveStrings(artifactCardStrings, useKitLocale(), stringsOverride);
	const canPreview = useArtifactPreview();
	// 文件名是否被省略号截断：决定 hover 时要不要弹 tooltip（没截断就不弹）。
	const nameRef = useRef<HTMLElement | null>(null);
	const [nameOverflow, setNameOverflow] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: 文件名变化只改文字不改容器宽度，ResizeObserver 观察不到，需重新量测
	useEffect(() => {
		const node = nameRef.current;
		if (!node) return;
		const check = () => setNameOverflow(node.scrollWidth > node.clientWidth + 1);
		check();
		const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
		resize?.observe(node);
		return () => resize?.disconnect();
	}, [filename]);
	// 服务端产物的 content_type 常是 octet-stream，按文件名再解析一次，meta 才显示「图片」而不是只剩体积。
	const contentTypeLabel = typeLabel(resolveArtifactType(contentType, filename, ""), strings);
	const metaText = [contentTypeLabel, formatFileSize(size)].filter(Boolean).join(" · ");
	const fileType = fileIconType(filename, contentType);
	// 预览入口同时受宿主预览通道（ArtifactPreviewProvider）与内置类型门控约束，避免点「眼睛」却触发下载。
	const openable = Boolean(onOpen) && canPreview(filename, contentType) && canPreviewArtifact(filename, contentType);
	const actionClass =
		"cursor-pointer rounded-[var(--kit-radius-xs)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";
	const iconActionClass = `grid size-6 shrink-0 cursor-pointer place-items-center rounded-[var(--kit-radius-xs)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none enabled:hover:bg-[var(--kit-nav-active)] enabled:hover:text-[var(--kit-fg)] ${actionClass}`;
	return (
		<div
			className={`flex w-[460px] max-w-full min-w-0 items-center gap-4 rounded-[var(--kit-radius)] border border-[var(--kit-border)] [background:var(--kit-artifact-bg)] px-5 py-4 ${className ?? ""}`}
		>
			<span
				aria-hidden
				className="grid size-12 shrink-0 place-items-center rounded-[var(--kit-radius-sm)] bg-[var(--kit-artifact-icon-bg)]"
			>
				<FileTypeIcon type={fileType ?? "file"} size={24} />
			</span>
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<div className="flex w-full min-w-0 items-center gap-2">
					{/* 文件名限宽截断：超长时省略号 + 悬停 tooltip（未截断不弹）。 */}
					<Tooltip content={nameOverflow ? filename : undefined} className="block min-w-0 flex-1">
						{openable ? (
							<button
								ref={(node) => {
									nameRef.current = node;
								}}
								type="button"
								aria-label={format(strings.open, { name: filename })}
								onClick={onOpen}
								className={`block w-full min-w-0 truncate text-left text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] font-medium text-[var(--kit-fg)] enabled:hover:underline ${actionClass}`}
							>
								{filename}
							</button>
						) : (
							<span
								ref={(node) => {
									nameRef.current = node;
								}}
								className="block w-full min-w-0 truncate text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] font-medium text-[var(--kit-fg)]"
							>
								{filename}
							</span>
						)}
					</Tooltip>
					{/* 预览/下载成组：按钮 24、组内 4 间距，避免两个图标离得过远。 */}
					{openable || onDownload ? (
						<span className="flex shrink-0 items-center gap-1">
							{openable ? (
								<button
									type="button"
									aria-label={format(strings.open, { name: filename })}
									title={format(strings.open, { name: filename })}
									onClick={onOpen}
									className={iconActionClass}
								>
									<PreviewIcon size={14} />
								</button>
							) : null}
							{onDownload ? (
								<button
									type="button"
									aria-label={format(strings.downloadAria, { name: filename })}
									title={strings.download}
									onClick={onDownload}
									className={iconActionClass}
								>
									<svg
										aria-hidden
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										strokeWidth="1.5"
										strokeLinecap="round"
										strokeLinejoin="round"
										className="size-3.5"
									>
										<path d="M12 4v12m0 0 5-5m-5 5-5-5M5 20h14" />
									</svg>
								</button>
							) : null}
						</span>
					) : null}
				</div>
				{metaText ? (
					<div className="text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)]">
						{metaText}
					</div>
				) : null}
			</div>
		</div>
	);
}
