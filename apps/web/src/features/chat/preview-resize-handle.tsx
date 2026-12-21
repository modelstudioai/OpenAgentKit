import {
	type KeyboardEvent as ReactKeyboardEvent,
	type MouseEvent as ReactMouseEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";

/** 对话区分栏夹取区间（模型体验稿 text-chat/index.tsx 131-132）：对话区最小 354px，
 * 上限为窗口宽的 0.72（预览区至少保留 28%）。 */
const MIN_CHAT_PANEL_WIDTH = 354;
const MAX_CHAT_PANEL_RATIO = 0.72;

const KEYBOARD_STEP_PX = 16;

/** 对话区与预览区之间的拖拽分割线（复刻模型体验稿 PreviewResizeHandle）：
 * 按住向左拖 = 预览加宽、对话区收窄，宽度夹在 [minWidth, maxWidth] 内；
 * 聚焦后左右方向键每次步进 16px。移动端预览整屏覆盖，分割线由调用方隐藏。
 * 稿内分割线为不可见的 6px 窄条（仅 col-resize 光标），视觉太小难以按准，
 * 这里用 after 伪元素左右各外扩 10px 作为热区（z-[3] 盖过相邻面板边缘）。 */
export interface PreviewResizeHandleProps {
	/** 当前对话区宽度（仅用于 aria-valuenow；未拖过时为 null，不报数值）。 */
	width: number | null;
	/** 拖动/键盘步进的基准宽度：未拖过时由调用方实测当前对话区宽度。 */
	startWidth(): number;
	minWidth: number;
	maxWidth: number;
	onWidthChange(width: number): void;
	ariaLabel: string;
}

export function PreviewResizeHandle({
	width,
	startWidth,
	minWidth,
	maxWidth,
	onWidthChange,
	ariaLabel,
}: PreviewResizeHandleProps) {
	const draggingRef = useRef(false);
	const clamp = useCallback((value: number) => Math.min(Math.max(value, minWidth), maxWidth), [minWidth, maxWidth]);

	const handleMouseDown = useCallback(
		(event: ReactMouseEvent) => {
			event.preventDefault();
			draggingRef.current = true;
			const startX = event.clientX;
			const base = startWidth();
			const onMove = (moveEvent: MouseEvent) => {
				if (!draggingRef.current) return;
				onWidthChange(clamp(base + (moveEvent.clientX - startX)));
			};
			const onUp = () => {
				draggingRef.current = false;
				document.removeEventListener("mousemove", onMove);
				document.removeEventListener("mouseup", onUp);
				document.body.style.cursor = "";
				document.body.style.userSelect = "";
			};
			document.body.style.cursor = "col-resize";
			document.body.style.userSelect = "none";
			document.addEventListener("mousemove", onMove);
			document.addEventListener("mouseup", onUp);
		},
		[clamp, onWidthChange, startWidth],
	);

	const handleKeyDown = useCallback(
		(event: ReactKeyboardEvent) => {
			if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
			event.preventDefault();
			onWidthChange(clamp(startWidth() + (event.key === "ArrowLeft" ? -KEYBOARD_STEP_PX : KEYBOARD_STEP_PX)));
		},
		[clamp, onWidthChange, startWidth],
	);

	return (
		// biome-ignore lint/a11y/useSemanticElements: 可拖拽分割线需要键盘交互，hr 不可交互不适用
		<div
			role="separator"
			aria-orientation="vertical"
			aria-label={ariaLabel}
			aria-valuenow={width === null ? undefined : Math.round(width)}
			aria-valuemin={minWidth}
			aria-valuemax={maxWidth}
			tabIndex={0}
			onMouseDown={handleMouseDown}
			onKeyDown={handleKeyDown}
			className="relative z-[3] hidden w-1.5 shrink-0 cursor-col-resize self-stretch focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)] md:block after:absolute after:inset-y-0 after:-left-2.5 after:-right-2.5 after:content-['']"
		/>
	);
}

/** 预览分栏壳：对话区 wrapper + 拖拽分割线。预览未打开或未拖动时对话区 flex-1（与预览 1:1），
 * 拖过分割线后改显式宽度；每次打开预览回到默认比例（稿在关闭时解除「已拖动」、重开回默认，
 * 此处等价在打开时清零）。全屏态预览整屏覆盖，分割线不渲染；移动端由 CSS 隐藏分割线。 */
export function PreviewSplit({
	hasPreview,
	fullscreen,
	ariaLabel,
	children,
}: {
	hasPreview: boolean;
	fullscreen: boolean;
	ariaLabel: string;
	children: ReactNode;
}) {
	const [chatWidth, setChatWidth] = useState<number | null>(null);
	const chatRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (hasPreview) setChatWidth(null);
	}, [hasPreview]);
	const resized = hasPreview && chatWidth !== null;
	return (
		<>
			<div
				ref={chatRef}
				className={`flex min-h-0 min-w-0 ${resized ? "shrink-0" : "flex-1"}`}
				style={resized ? { width: chatWidth } : undefined}
			>
				{children}
			</div>
			{hasPreview && !fullscreen ? (
				<PreviewResizeHandle
					width={chatWidth}
					startWidth={() => chatWidth ?? chatRef.current?.getBoundingClientRect().width ?? MIN_CHAT_PANEL_WIDTH}
					minWidth={MIN_CHAT_PANEL_WIDTH}
					maxWidth={Math.round(window.innerWidth * MAX_CHAT_PANEL_RATIO)}
					onWidthChange={setChatWidth}
					ariaLabel={ariaLabel}
				/>
			) : null}
		</>
	);
}
