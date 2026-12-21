import { type ReactNode, useEffect, useRef } from "react";

/** 渐变热区字符数（bfal 稿 HOT = 6）。 */
const HOT_CHARS = 6;
/** 量取误差容忍（亚像素），避免正常贴边的文字被误判成越界。 */
const CLIP_EPSILON = 1;
/** 光标宽度与它和末尾字的间距。 */
const CARET_WIDTH = 2;
const CARET_GAP = 2;

/** 取容器内最后一个含可见文字的文本节点。 */
function findLastTextNode(root: HTMLElement): Text | null {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
		acceptNode: (node) => ((node.nodeValue || "").trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
	});
	let last: Text | null = null;
	let current = walker.nextNode();
	while (current) {
		last = current as Text;
		current = walker.nextNode();
	}
	return last;
}

/** 量取末尾字符矩形：末尾跨行会得到多个矩形，逐字收缩起点直到只落在最后一行，
 * 否则叠层会横跨两行、盖到不该盖的位置。 */
function measureTail(node: Text): { rect: DOMRect; text: string } | null {
	const full = node.nodeValue || "";
	if (!full) return null;
	const range = document.createRange();
	for (let start = Math.max(0, full.length - HOT_CHARS); start < full.length; start += 1) {
		range.setStart(node, start);
		range.setEnd(node, full.length);
		const rects = range.getClientRects();
		const first = rects[0];
		if (rects.length === 1 && first && first.width > 0) return { rect: first, text: full.slice(start) };
	}
	return null;
}

/** 求文本节点到 root 之间所有裁剪祖先（overflow != visible）的可见区交集。
 * 叠层挂在 root 上、不在正文子树里，不会被这些祖先裁剪，必须自己判越界。 */
function findClipBox(
	node: Text,
	root: HTMLElement,
): { left: number; top: number; right: number; bottom: number } | null {
	let box: { left: number; top: number; right: number; bottom: number } | null = null;
	let el = node.parentElement;
	while (el && el !== root) {
		const { overflowX, overflowY } = window.getComputedStyle(el);
		if (overflowX !== "visible" || overflowY !== "visible") {
			const rect = el.getBoundingClientRect();
			box = box
				? {
						left: Math.max(box.left, rect.left),
						top: Math.max(box.top, rect.top),
						right: Math.min(box.right, rect.right),
						bottom: Math.min(box.bottom, rect.bottom),
					}
				: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
		}
		el = el.parentElement;
	}
	return box;
}

/**
 * 把渐变与光标叠层定位到正文末尾字上；不满足条件时隐藏叠层。
 * 每次 chunk 重渲染后调用一次（effect 无依赖数组）。
 */
function positionOverlay(
	root: HTMLElement,
	content: HTMLElement,
	hot: HTMLSpanElement,
	caret: HTMLSpanElement,
	active: boolean,
): void {
	const hide = () => {
		hot.style.display = "none";
		caret.style.display = "none";
	};
	if (!active || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
		hide();
		return;
	}

	// 只在正文子树里找：叠层 span 自己也带文本节点，若一并遍历，第二次起会把叠层
	// 自身当成「最后一个文本节点」，叠层就盖到自己身上、永远不再前进。
	const node = findLastTextNode(content);
	if (!node) {
		hide();
		return;
	}
	const tail = measureTail(node);
	if (!tail) {
		hide();
		return;
	}

	const { rect, text } = tail;
	// 末尾字若落在表格等横向滚动容器的可见区之外（已被裁掉），照实绘制会甩到容器外，直接不画。
	const clip = findClipBox(node, root);
	if (
		clip &&
		(rect.left < clip.left - CLIP_EPSILON ||
			rect.right > clip.right + CLIP_EPSILON ||
			rect.top < clip.top - CLIP_EPSILON ||
			rect.bottom > clip.bottom + CLIP_EPSILON)
	) {
		hide();
		return;
	}

	const rootRect = root.getBoundingClientRect();
	const left = rect.left - rootRect.left;
	const top = rect.top - rootRect.top;

	// 字体必须与原节点一致，否则叠层字形对不上真实文字。
	// 逐项拷而不用 font 缩写：部分浏览器在字体族含空格/中文时会返回空字符串。
	const parent = node.parentElement;
	if (parent) {
		const computed = window.getComputedStyle(parent);
		hot.style.fontFamily = computed.fontFamily;
		hot.style.fontSize = computed.fontSize;
		hot.style.fontWeight = computed.fontWeight;
		hot.style.fontStyle = computed.fontStyle;
		hot.style.lineHeight = `${rect.height}px`;
		hot.style.letterSpacing = computed.letterSpacing;
	}
	hot.textContent = text;
	hot.style.display = "block";
	hot.style.left = `${left}px`;
	hot.style.top = `${top}px`;
	hot.style.height = `${rect.height}px`;

	// 光标在末尾字右侧，紧贴裁剪边缘时会溢出到容器外，这种情况只画渐变不画光标。
	if (clip && rect.right + CARET_GAP + CARET_WIDTH > clip.right + CLIP_EPSILON) {
		caret.style.display = "none";
		return;
	}
	caret.style.display = "block";
	caret.style.left = `${left + rect.width + CARET_GAP}px`;
	caret.style.top = `${top}px`;
	caret.style.height = `${rect.height}px`;
}

/**
 * 流式出字特效（bfal 稿）：正文末尾若干字叠一层流动渐变 + 闪烁光标。
 * 只读量取 + 自绘叠层：用 Range 量出末尾字符的屏幕矩形，把自绘 span 覆盖到该位置，
 * 字体逐项从原节点拷贝保证与真实字形对齐；不切 React 托管的文本节点，Markdown 照常更新。
 * 仅流式中的最后一个正文块启用（多个渐变段会停在各自末行不动）；prefers-reduced-motion 不出特效。
 */
export function StreamingText({ children, active = false }: { children: ReactNode; active?: boolean }) {
	const rootRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const hotRef = useRef<HTMLSpanElement>(null);
	const caretRef = useRef<HTMLSpanElement>(null);

	// 每次 chunk 重渲染后都要重新定位，故不设依赖数组。
	useEffect(() => {
		const root = rootRef.current;
		const content = contentRef.current;
		const hot = hotRef.current;
		const caret = caretRef.current;
		if (root && content && hot && caret) positionOverlay(root, content, hot, caret, active);
	});

	return (
		<div ref={rootRef} className="relative min-w-0">
			{/* 测量只限于这层，不包含下方叠层，否则会量到叠层自己的文本。 */}
			<div ref={contentRef}>{children}</div>
			{/* 叠层由本组件自绘，不属于 Markdown 的 DOM，重渲染时不会与 React 打架。 */}
			<span
				ref={hotRef}
				aria-hidden="true"
				className="pointer-events-none absolute hidden whitespace-pre opacity-85 bg-clip-text text-transparent [background-image:var(--kit-stream-hot)] [background-size:200%_100%] [-webkit-background-clip:text] [-webkit-text-fill-color:transparent] [filter:drop-shadow(0_0_4px_var(--kit-stream-glow))] [mask-image:linear-gradient(90deg,rgba(0,0,0,0)_0%,rgba(0,0,0,0.18)_30%,rgba(0,0,0,0.65)_54%,#000_80%)] [animation:kit-stream-flow_var(--kit-stream-period)_linear_infinite]"
			/>
			<span
				ref={caretRef}
				aria-hidden="true"
				className="pointer-events-none absolute hidden w-0.5 rounded-[1px] bg-[var(--kit-fg)] opacity-90 [animation:kit-caret-blink_1s_cubic-bezier(0.4,0,0.2,1)_infinite]"
			/>
		</div>
	);
}
