import { createContext, type ReactNode, useContext } from "react";
import { fileIconType, typeLabel } from "../file-card/index.tsx";
import { FileTypeIcon } from "../file-icons/index.tsx";
import { DownloadIcon, PreviewIcon } from "../icons/index.tsx";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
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
	const canPreview = useArtifactPreview();
	const typeText = typeLabel(contentType, strings);
	const fileType = fileIconType(filename, contentType);
	const actionClass =
		"cursor-pointer rounded-[var(--kit-radius-xs)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";

	const bodyClass = "flex min-w-0 grow items-center gap-2.5 text-left";
	const extension = filename.match(/.(\.[a-z0-9]{1,10})$/i)?.[1];
	const content = (
		<>
			<span
				aria-hidden
				className="grid size-10 shrink-0 place-items-center rounded-[var(--kit-radius-sm)] bg-[var(--kit-artifact-icon-bg)]"
			>
				<FileTypeIcon type={fileType ?? "file"} size={24} />
			</span>
			<span className="flex min-w-0 grow flex-col">
				<span
					className="flex min-w-0 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] font-medium text-[var(--kit-fg)] group-hover/preview:underline"
					title={filename}
				>
					<span className="truncate">{extension ? filename.slice(0, -extension.length) : filename}</span>
					{extension ? <span className="max-w-full shrink-0 truncate">{extension}</span> : null}
				</span>
				{typeText ? (
					<span className="truncate text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]">
						{typeText}
					</span>
				) : null}
			</span>
		</>
	);
	return (
		<div
			className={`my-2 flex w-fit max-w-full min-w-0 items-center gap-1 rounded-[var(--kit-radius)] border border-[var(--kit-border)] [background:var(--kit-artifact-bg)] p-2.5 ${className ?? ""}`}
		>
			{onOpen && canPreview(filename, contentType) ? (
				<button
					type="button"
					aria-label={format(strings.open, { name: filename })}
					title={format(strings.open, { name: filename })}
					onClick={onOpen}
					className={`group/preview text-[var(--kit-fg-muted)] hover:text-[var(--kit-fg)] ${bodyClass} ${actionClass}`}
				>
					{content}
					<span className="grid size-8 shrink-0 place-items-center">
						<PreviewIcon size={18} />
					</span>
				</button>
			) : (
				<span className={bodyClass}>{content}</span>
			)}
			{onDownload ? (
				<button
					type="button"
					aria-label={format(strings.downloadAria, { name: filename })}
					title={strings.download}
					onClick={onDownload}
					className={`grid size-8 shrink-0 place-items-center text-[var(--kit-fg-muted)] hover:bg-[var(--kit-nav-active)] hover:text-[var(--kit-fg)] ${actionClass}`}
				>
					<DownloadIcon />
				</button>
			) : null}
		</div>
	);
}
