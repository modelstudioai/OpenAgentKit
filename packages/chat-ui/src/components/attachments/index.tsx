import { forwardRef, type ReactNode, useEffect, useImperativeHandle, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fileIconType } from "../file-card/index.tsx";
import { FileTypeIcon } from "../file-icons/index.tsx";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import attachmentsStrings, { type AttachmentsStrings } from "./strings.ts";

export interface AttachmentItem {
	uid: string;
	name: string;
	size?: number;
	type?: string;
	status?: "uploading" | "done" | "error";
	percent?: number;
	thumbUrl?: string;
	description?: ReactNode;
}

export interface AttachmentFileCardProps {
	item: AttachmentItem;
	onRemove?: (item: AttachmentItem) => void;
	/** 失败态图标位变重试按钮；缺省仅展示失败文案。 */
	onRetry?: () => void;
	disabled?: boolean;
	/** 移除退场中：按 --kit-animate-attachment-out 收窄淡出。 */
	exiting?: boolean;
	className?: string;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<AttachmentsStrings>;
}

export interface AttachmentsPlaceholder {
	icon?: ReactNode;
	title?: ReactNode;
	description?: ReactNode;
}

export type AttachmentsSemantic = "root" | "list" | "item" | "placeholder" | "drop";

export interface AttachmentsProps {
	items?: AttachmentItem[];
	/** 内置文件选择、拖放得到的文件；上传由调用方完成，再把结果写回 items */
	onSelectFiles?: (files: File[]) => void;
	/** 提供时由宿主选择文件（如 Electron 对话框），不再使用内置 input */
	onPick?: () => void;
	onRemove?: (item: AttachmentItem) => void;
	/** 失败附件的重试；透传给 AttachmentFileCard。 */
	onRetry?: () => void;
	accept?: string;
	multiple?: boolean;
	maxCount?: number;
	disabled?: boolean;
	overflow?: "wrap" | "scrollX" | "scrollY";
	placeholder?: AttachmentsPlaceholder | ((type: "inline" | "drop") => AttachmentsPlaceholder);
	/** 扩大拖放区域；该元素需要 position: relative，拖放提示会覆盖在它上面 */
	getDropContainer?: () => HTMLElement | null | undefined;
	className?: string;
	classNames?: Partial<Record<AttachmentsSemantic, string>>;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<AttachmentsStrings>;
}

export interface AttachmentsRef {
	nativeElement: HTMLDivElement | null;
	/** 打开文件选择（有 onPick 时调用 onPick） */
	select: () => void;
}

/** 移除退场时长：与 --kit-animate-attachment-out 的 220ms 对齐。 */
const EXIT_DURATION_MS = 220;

function cx(...names: Array<string | false | undefined>): string {
	return names.filter(Boolean).join(" ");
}

function defaultPlaceholder(type: "inline" | "drop", strings: AttachmentsStrings): AttachmentsPlaceholder {
	return type === "inline"
		? { title: strings.inlineTitle, description: strings.inlineDescription }
		: { title: strings.dropTitle };
}

function PlaceholderBody({ placeholder }: { placeholder: AttachmentsPlaceholder }) {
	return (
		<>
			{placeholder.icon ? (
				<span aria-hidden className="text-[22px]">
					{placeholder.icon}
				</span>
			) : null}
			{placeholder.title ? (
				<span className="text-[length:var(--kit-text-label)] font-medium text-[var(--kit-fg)]">
					{placeholder.title}
				</span>
			) : null}
			{placeholder.description ? (
				<span className="text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
					{placeholder.description}
				</span>
			) : null}
		</>
	);
}

/** 独立附件卡（bailian-web BailianBox AttachmentFileCard 形态）：68 高 16 圆角，上传中整卡
 * 被扫光层覆盖，失败时图标位变重试入口；上传与移除节奏由调用方持有。 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 卡片状态与说明按展示顺序平铺，拆分反而割裂阅读顺序
export function AttachmentFileCard({
	item,
	onRemove,
	onRetry,
	disabled = false,
	exiting = false,
	className,
	strings: stringsOverride,
}: AttachmentFileCardProps) {
	const strings = resolveStrings(attachmentsStrings, useKitLocale(), stringsOverride);
	const uploading = item.status === "uploading";
	const failed = item.status === "error";
	const removable = onRemove !== undefined && !uploading && !disabled;
	const retryable = failed && onRetry !== undefined && !disabled;
	const media = Boolean(item.thumbUrl);
	const iconType = fileIconType(item.name, item.type) ?? "file";
	const extension = item.name.includes(".") ? (item.name.split(".").pop()?.toUpperCase() ?? "") : "";
	const percentText =
		item.percent === undefined
			? strings.uploading
			: format(strings.uploadingPercent, { percent: Math.round(item.percent) });
	const removeButton = removable ? (
		<button
			type="button"
			aria-label={format(strings.removeAria, { name: item.name })}
			onClick={() => onRemove?.(item)}
			className={cx(
				"grid size-4 shrink-0 place-items-center rounded-full bg-[var(--kit-mask)] text-white transition-[background-color,transform] duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-mask-strong)] active:scale-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]",
				media ? "absolute top-1.5 right-1.5 z-[1]" : "ml-auto",
			)}
		>
			<svg
				aria-hidden
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth={2}
				strokeLinecap="round"
				className="size-3"
			>
				<path d="m6 6 12 12M18 6 6 18" />
			</svg>
		</button>
	) : null;
	return (
		<div
			className={cx(
				"relative flex shrink-0 items-center overflow-hidden rounded-[var(--kit-radius-card)] border border-[var(--kit-border)] bg-[var(--kit-surface)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)]",
				media
					? "h-[68px] w-[60px]"
					: "h-[68px] min-w-[183px] max-w-[280px] gap-3 py-1.5 pr-1.5 pl-2 hover:bg-[var(--kit-fill-faint)]",
				disabled && "opacity-50",
				exiting && "[animation:var(--kit-animate-attachment-out)]",
				className,
			)}
		>
			{media ? (
				<img src={item.thumbUrl} alt="" className="absolute inset-0 h-full w-full rounded-[inherit] object-cover" />
			) : (
				<>
					{failed ? (
						retryable ? (
							<button
								type="button"
								aria-label={format(strings.retryAria, { name: item.name })}
								onClick={onRetry}
								className="group relative grid size-10 shrink-0 place-items-center rounded-[var(--kit-radius-icon-sm)] bg-[var(--kit-fill-faint)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
							>
								<FileTypeIcon type={iconType} size={24} className="opacity-60" />
								<span className="absolute inset-0 grid place-items-center rounded-[inherit] bg-[var(--kit-mask-strong)] opacity-0 transition-opacity duration-[var(--kit-duration-fast)] group-hover:opacity-100 group-focus-visible:opacity-100">
									<svg
										aria-hidden
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										strokeWidth={1.5}
										strokeLinecap="round"
										strokeLinejoin="round"
										className="size-4 text-white"
									>
										<path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4h-4" />
									</svg>
								</span>
							</button>
						) : (
							<span className="grid size-10 shrink-0 place-items-center rounded-[var(--kit-radius-icon-sm)] bg-[var(--kit-fill-faint)]">
								<FileTypeIcon type={iconType} size={24} className="opacity-60" />
							</span>
						)
					) : (
						<span className="grid size-[52px] shrink-0 place-items-center rounded-[var(--kit-radius-icon-sm)] bg-[var(--kit-fill-faint)]">
							<FileTypeIcon type={iconType} size={32} />
						</span>
					)}
					<div className={cx("flex min-w-0 flex-1 flex-col gap-1", uploading && "invisible")}>
						<span
							className="min-w-0 truncate text-[length:var(--kit-text-base)] font-medium leading-[1.571] text-[var(--kit-fg)]"
							title={item.name}
						>
							{item.name}
						</span>
						<span className="min-w-0 truncate text-[length:var(--kit-text-label)] leading-[1.538] text-[var(--kit-fg-muted)]">
							{failed ? (
								<span className="text-[var(--kit-danger)]">{item.description || strings.uploadFailed}</span>
							) : (
								item.description || extension
							)}
						</span>
					</div>
				</>
			)}
			{removeButton}
			{uploading ? (
				<div role="status" aria-label={percentText} className="absolute inset-0 overflow-hidden rounded-[inherit]">
					<div
						aria-hidden
						className="absolute inset-0 bg-[var(--kit-upload-sheen-base)] bg-[image:var(--kit-upload-sheen)]"
					/>
					<div
						aria-hidden
						className="absolute inset-y-0 w-1/2 bg-[image:var(--kit-sheen-band)] [animation:var(--kit-animate-sheen)]"
					/>
					<span className="absolute inset-0 grid place-items-center text-[length:var(--kit-text-label)] leading-[1.538] text-[var(--kit-fg)] [font-variant-numeric:tabular-nums]">
						{percentText}
					</span>
				</div>
			) : null}
		</div>
	);
}

/** 附件列表与选择入口。组件只负责选择、拖放与展示；上传、挂载由调用方经 hooks 完成。 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 空态、列表、拖放覆盖层按状态平铺，拆分反而割裂阅读顺序
const AttachmentsBase = forwardRef<AttachmentsRef, AttachmentsProps>(function Attachments(
	{
		items = [],
		onSelectFiles,
		onPick,
		onRemove,
		onRetry,
		accept,
		multiple = true,
		maxCount,
		disabled = false,
		overflow = "wrap",
		placeholder,
		getDropContainer,
		className,
		classNames = {},
		strings: stringsOverride,
	},
	ref,
) {
	const strings = resolveStrings(attachmentsStrings, useKitLocale(), stringsOverride);
	const rootRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement | null>(null);
	const [dropTarget, setDropTarget] = useState<HTMLElement | null>(null);
	// 移除先走 220ms 退场动画再交还调用方，退场中的条目不再响应点击。
	const [exiting, setExiting] = useState<Set<string>>(() => new Set());
	const exitTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
	const [scrollable, setScrollable] = useState(false);
	const resolvePlaceholder = (type: "inline" | "drop") =>
		(typeof placeholder === "function" ? placeholder(type) : type === "inline" ? placeholder : undefined) ??
		defaultPlaceholder(type, strings);

	const remaining = maxCount === undefined ? Number.POSITIVE_INFINITY : Math.max(0, maxCount - items.length);
	const accepting = !disabled && remaining > 0 && Boolean(onPick || onSelectFiles);
	const select = () => {
		if (!accepting) return;
		if (onPick) onPick();
		else inputRef.current?.click();
	};
	const receive = (files: File[]) => {
		if (!accepting) return;
		const picked = files.slice(0, multiple ? remaining : Math.min(1, remaining));
		if (picked.length > 0) onSelectFiles?.(picked);
	};
	// 拖放监听挂在原生事件上，回调可能在任意一次渲染之后触发，因此经 ref 读最新值
	const receiveRef = useRef(receive);
	receiveRef.current = receive;
	const onRemoveRef = useRef(onRemove);
	onRemoveRef.current = onRemove;
	const handleRemove = (item: AttachmentItem) => {
		if (exiting.has(item.uid)) return;
		setExiting((current) => {
			const next = new Set(current);
			next.add(item.uid);
			return next;
		});
		const timer = setTimeout(() => {
			exitTimers.current.delete(timer);
			setExiting((current) => {
				const next = new Set(current);
				next.delete(item.uid);
				return next;
			});
			onRemoveRef.current?.(item);
		}, EXIT_DURATION_MS);
		exitTimers.current.add(timer);
	};
	useEffect(() => {
		const timers = exitTimers.current;
		return () => {
			for (const timer of timers) clearTimeout(timer);
		};
	}, []);
	// 横向溢出时按 BailianBox 形态补两侧渐隐；可滚动状态随内容与视口宽度变化重算。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 内容增减不改变列表元素尺寸，ResizeObserver 观察不到，需按条目数重算
	useEffect(() => {
		const element = listRef.current;
		if (!element || overflow !== "scrollX") return;
		const update = () => setScrollable(element.scrollWidth > element.clientWidth + 4);
		update();
		element.addEventListener("scroll", update, { passive: true });
		const observer = new ResizeObserver(update);
		observer.observe(element);
		return () => {
			element.removeEventListener("scroll", update);
			observer.disconnect();
		};
	}, [overflow, items.length]);

	useImperativeHandle(ref, () => ({
		get nativeElement() {
			return rootRef.current;
		},
		select,
	}));

	useEffect(() => {
		const container = getDropContainer?.() ?? rootRef.current;
		if (!container || !accepting || !onSelectFiles) return;
		let depth = 0;
		const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;
		const enter = (event: DragEvent) => {
			if (!hasFiles(event)) return;
			depth += 1;
			setDropTarget(container);
		};
		const over = (event: DragEvent) => {
			if (hasFiles(event)) event.preventDefault();
		};
		const leave = () => {
			depth = Math.max(0, depth - 1);
			if (depth === 0) setDropTarget(null);
		};
		const drop = (event: DragEvent) => {
			if (!hasFiles(event)) return;
			event.preventDefault();
			depth = 0;
			setDropTarget(null);
			receiveRef.current(Array.from(event.dataTransfer?.files ?? []));
		};
		container.addEventListener("dragenter", enter);
		container.addEventListener("dragover", over);
		container.addEventListener("dragleave", leave);
		container.addEventListener("drop", drop);
		return () => {
			container.removeEventListener("dragenter", enter);
			container.removeEventListener("dragover", over);
			container.removeEventListener("dragleave", leave);
			container.removeEventListener("drop", drop);
		};
	}, [getDropContainer, accepting, onSelectFiles]);

	const dropOverlay = dropTarget ? (
		<div
			className={cx(
				"pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 rounded-[inherit] border-2 border-dashed border-[var(--kit-accent)] bg-[var(--kit-surface)]/90",
				classNames.drop,
			)}
		>
			<PlaceholderBody placeholder={resolvePlaceholder("drop")} />
		</div>
	) : null;

	return (
		<div ref={rootRef} className={cx("relative min-w-0", className, classNames.root)}>
			{onPick ? null : (
				<input
					ref={inputRef}
					type="file"
					hidden
					tabIndex={-1}
					accept={accept}
					multiple={multiple}
					onChange={(event) => {
						const files = Array.from(event.target.files ?? []);
						event.target.value = "";
						receive(files);
					}}
				/>
			)}
			{items.length === 0 ? (
				<button
					type="button"
					onClick={select}
					disabled={!accepting}
					className={cx(
						"flex w-full flex-col items-center gap-1 rounded-[var(--kit-radius-sm)] border border-dashed border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] px-4 py-5 text-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] enabled:hover:border-[var(--kit-accent)] disabled:cursor-not-allowed disabled:opacity-50",
						classNames.placeholder,
					)}
				>
					<PlaceholderBody placeholder={resolvePlaceholder("inline")} />
				</button>
			) : (
				<>
					{overflow === "scrollX" && scrollable ? (
						<>
							<div
								aria-hidden
								className="pointer-events-none absolute inset-y-0 left-0 z-[1] w-[52px] bg-gradient-to-r from-[var(--kit-surface)] to-transparent"
							/>
							<div
								aria-hidden
								className="pointer-events-none absolute inset-y-0 right-0 z-[1] w-[52px] bg-gradient-to-l from-[var(--kit-surface)] to-transparent"
							/>
						</>
					) : null}
					<div
						ref={listRef}
						className={cx(
							"flex min-w-0 gap-3",
							overflow === "scrollX" ? "overflow-x-auto overscroll-x-contain p-1" : "flex-wrap",
							overflow === "scrollY" && "max-h-40 overflow-y-auto",
							classNames.list,
						)}
					>
						{items.map((item) => (
							<AttachmentFileCard
								key={item.uid}
								item={item}
								onRemove={onRemove ? handleRemove : undefined}
								onRetry={onRetry}
								disabled={disabled}
								exiting={exiting.has(item.uid)}
								className={classNames.item}
								strings={strings}
							/>
						))}
						{accepting ? (
							<button
								type="button"
								aria-label={strings.addFile}
								onClick={select}
								className="grid w-14 shrink-0 place-items-center rounded-[var(--kit-radius-card)] border border-dashed border-[var(--kit-border)] text-[length:var(--kit-text-title)] text-[var(--kit-fg-muted)] hover:border-[var(--kit-accent)] hover:text-[var(--kit-accent)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
							>
								＋
							</button>
						) : null}
					</div>
				</>
			)}
			{dropOverlay && dropTarget !== rootRef.current
				? createPortal(dropOverlay, dropTarget as HTMLElement)
				: dropOverlay}
		</div>
	);
});

export const Attachments = Object.assign(AttachmentsBase, { FileCard: AttachmentFileCard });
