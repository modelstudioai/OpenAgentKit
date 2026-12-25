import type { ReactNode } from "react";
import type { FileTypeIconName } from "../file-icons/index.tsx";
import { FileTypeIcon } from "../file-icons/index.tsx";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import fileCardStrings, { type FileCardStrings } from "./strings.ts";

export interface FileCardProps {
	name: string;
	/** MIME 类型；省略时按文件扩展名展示图标。 */
	type?: string;
	/** 调用方提供的缩略图地址，组件不会自行读取文件。 */
	src?: string;
	description?: ReactNode;
	loading?: boolean;
	disabled?: boolean;
	onClick?: () => void;
	onDownload?: () => void;
	className?: string;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<FileCardStrings>;
}

function cx(...values: Array<string | false | undefined>): string {
	return values.filter(Boolean).join(" ");
}

/** 徽标字符判定：按 MIME 与扩展名给缩写（IMG/AUD/PDF…），用于已知类型的字符徽标。 */
export function fileIcon(name: string, type = ""): string {
	const extension = name.includes(".") ? (name.split(".").pop()?.toUpperCase() ?? "") : "";
	if (type.startsWith("image/") || ["PNG", "JPG", "JPEG", "GIF", "WEBP", "SVG"].includes(extension)) return "IMG";
	if (type.startsWith("audio/")) return "AUD";
	if (type.startsWith("video/")) return "VID";
	if (type === "application/pdf" || extension === "PDF") return "PDF";
	if (["ZIP", "GZ", "TAR", "RAR", "7Z"].includes(extension)) return "ZIP";
	if (["XLS", "XLSX", "CSV"].includes(extension)) return "XLS";
	return extension.slice(0, 4) || "FILE";
}

/** 扩展名 → 彩色图标别名表：同名直配（doc/docx…），其余按通用家族归并；csv 沿用 fileIcon 的 XLS 归组。 */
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

/** 彩色文件类型判定：MIME 优先，其次扩展名（含常见别名）；无匹配返回 undefined，调用方回落 file 兜底图标。 */
export function fileIconType(name: string, type = ""): FileTypeIconName | undefined {
	if (type.startsWith("image/")) return "img";
	if (type.startsWith("audio/")) return "audio";
	if (type.startsWith("video/")) return "video";
	if (type === "application/pdf") return "pdf";
	const extension = name.includes(".") ? (name.split(".").pop()?.toLowerCase() ?? "") : "";
	return EXT_FILE_ICONS[extension];
}

/** MIME 友好叫法判定：未知类型不展示占位词，交给徽标表达；词典由调用方传入。 */
export function typeLabel(type: string | undefined, strings: Pick<FileCardStrings, "types">): string | undefined {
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

/** 徽标：有缩略图展示图片；已知类型保留字符徽标（IMG/AUD/PDF…），未知类型回落 file 灰色空白文件图标。 */
function FileBadge({ name, type, src }: { name: string; type?: string; src?: string }) {
	if (src) return <img src={src} alt="" className="h-9 w-9 shrink-0 rounded object-cover" />;
	if (!fileIconType(name, type)) return <FileTypeIcon type="file" size={36} className="shrink-0" />;
	return (
		<span
			aria-hidden
			className="grid h-9 w-9 shrink-0 place-items-center rounded bg-[var(--kit-surface)] text-[9px] font-semibold text-[var(--kit-fg-muted)]"
		>
			{fileIcon(name, type)}
		</span>
	);
}

/** 通用文件展示；预览、下载及宿主桥由调用方注入，组件不请求文件。 */
export function FileCard({
	name,
	type,
	src,
	description,
	loading = false,
	disabled = false,
	onClick,
	onDownload,
	className,
	strings: stringsOverride,
}: FileCardProps) {
	const strings = resolveStrings(fileCardStrings, useKitLocale(), stringsOverride);
	const inactive = disabled || loading;
	const activate = onClick ?? onDownload;
	const secondLine = loading ? strings.loading : description;
	const typeText = secondLine ? undefined : typeLabel(type, strings);
	const extension = name.match(/.(\.[a-z0-9]{1,10})$/i)?.[1];
	const filename = extension ? (
		<span className="flex min-w-0">
			<span className="truncate">{name.slice(0, -extension.length)}</span>
			<span className="max-w-full shrink-0 truncate">{extension}</span>
		</span>
	) : (
		name
	);
	const actionClass =
		"shrink-0 rounded-[var(--kit-radius-sm)] p-1.5 text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed";
	return (
		<div
			aria-busy={loading || undefined}
			className={cx(
				"flex w-56 max-w-full shrink-0 items-center gap-2.5 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] p-2",
				disabled && "opacity-50",
				className,
			)}
		>
			<FileBadge name={name} type={type} src={src} />
			<div className="flex min-w-0 flex-1 flex-col">
				<div className="flex min-w-0 items-baseline gap-1.5">
					{activate ? (
						<button
							type="button"
							disabled={inactive}
							aria-label={format(onClick ? strings.open : strings.download, { name })}
							title={name}
							onClick={activate}
							className="min-w-0 truncate rounded-[var(--kit-radius-sm)] text-left text-[length:var(--kit-text-label)] text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] enabled:hover:underline disabled:cursor-not-allowed"
						>
							{filename}
						</button>
					) : (
						<span className="min-w-0 truncate text-[length:var(--kit-text-label)] text-[var(--kit-fg)]" title={name}>
							{filename}
						</span>
					)}
					{typeText ? (
						<span className="shrink-0 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
							{typeText}
						</span>
					) : null}
				</div>
				{secondLine ? (
					<div className="text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">{secondLine}</div>
				) : null}
			</div>
			{onClick && onDownload ? (
				<button
					type="button"
					aria-label={format(strings.download, { name })}
					disabled={inactive}
					onClick={onDownload}
					className={`${actionClass} enabled:hover:bg-[var(--kit-surface)] enabled:hover:text-[var(--kit-fg)]`}
				>
					<svg
						aria-hidden
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.5"
						strokeLinecap="round"
						strokeLinejoin="round"
						className="h-4 w-4"
					>
						<path d="M12 4v12m0 0 5-5m-5 5-5-5M5 20h14" />
					</svg>
				</button>
			) : null}
		</div>
	);
}
