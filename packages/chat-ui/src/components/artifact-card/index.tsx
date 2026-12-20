import { previewableArtifactType, resolveArtifactType } from "@openagentkit/sdk/files";
import { fileIconType, typeLabel } from "../file-card/index.tsx";
import { FileTypeIcon } from "../file-icons/index.tsx";
import { PreviewIcon } from "../icons/index.tsx";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import artifactCardStrings, { type ArtifactCardStrings } from "./strings.ts";

/** 宿主预览通道能否承接该产物：图片/音视频/PDF/纯文本走新窗口，HTML 走业务侧沙箱面板；
 * PPTX 等其余类型只能下载，不提供预览入口（否则「预览」会退化成隐式下载）。 */
export function canPreviewArtifact(filename: string, contentType?: string): boolean {
	const resolvedType = resolveArtifactType(contentType, filename, "");
	return (
		resolvedType === "text/html" ||
		resolvedType === "application/xhtml+xml" ||
		previewableArtifactType(resolvedType)
	);
}

/** 会话产物卡（设计稿 322:22094）：图标块 + 文件名 + 预览/下载图标 + 类型 meta，宽度随内容自适应。 */
export function ArtifactCard({
	filename,
	contentType,
	onOpen,
	onDownload,
	className,
	strings: stringsOverride,
}: {
	filename: string;
	contentType?: string;
	onOpen?: () => void;
	onDownload?: () => void;
	className?: string;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<ArtifactCardStrings>;
}) {
	const strings = resolveStrings(artifactCardStrings, useKitLocale(), stringsOverride);
	const typeText = typeLabel(contentType, strings);
	const fileType = fileIconType(filename, contentType);
	// 预览入口只在宿主预览通道能承接该类型时出现，避免点「眼睛」却触发下载。
	const openable = Boolean(onOpen) && canPreviewArtifact(filename, contentType);
	const actionClass =
		"cursor-pointer rounded-[var(--kit-radius-xs)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";
	const iconActionClass = `grid size-7 shrink-0 cursor-pointer place-items-center rounded-[var(--kit-radius-xs)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none enabled:hover:bg-[var(--kit-nav-active)] enabled:hover:text-[var(--kit-fg)] ${actionClass}`;
	return (
		<div
			className={`my-2 flex w-fit max-w-full min-w-0 items-center gap-4 rounded-[var(--kit-radius)] border border-[var(--kit-border)] [background:var(--kit-artifact-bg)] px-5 py-4 ${className ?? ""}`}
		>
			<span
				aria-hidden
				className="grid size-12 shrink-0 place-items-center rounded-[var(--kit-radius-sm)] bg-[var(--kit-artifact-icon-bg)]"
			>
				<FileTypeIcon type={fileType ?? "file"} size={24} />
			</span>
			<div className="flex min-w-0 flex-col gap-1">
				<div className="flex min-w-0 items-center gap-2">
					{openable ? (
						<button
							type="button"
							aria-label={format(strings.open, { name: filename })}
							title={filename}
							onClick={onOpen}
							className={`min-w-0 truncate text-left text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] font-medium text-[var(--kit-fg)] enabled:hover:underline ${actionClass}`}
						>
							{filename}
						</button>
					) : (
						<span
							className="min-w-0 truncate text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] font-medium text-[var(--kit-fg)]"
							title={filename}
						>
							{filename}
						</span>
					)}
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
				</div>
				{typeText ? (
					<div className="text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)]">
						{typeText}
					</div>
				) : null}
			</div>
		</div>
	);
}
