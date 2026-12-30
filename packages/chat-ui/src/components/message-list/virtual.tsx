import type { ChatMessage } from "@openagentkit/sdk/messages";
import {
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";

/** 分窗渲染参数：行高未实测前按估算占位；窗口在视口上下各多渲染若干行吸收快速滚动。 */
const VIRTUALIZE_THRESHOLD = 24;
const VIRTUAL_OVERSCAN = 6;
const INITIAL_WINDOW = 60;
const ROW_HEIGHT_ESTIMATE = 160;

interface VirtualSlice {
	start: number;
	end: number;
}

export interface VirtualRowsState {
	enabled: boolean;
	slice: VirtualSlice | null;
	topPad: number;
	bottomPad: number;
	offsetsRef: RefObject<number[] | null>;
	measureRow: (id: string, element: HTMLElement | null) => void;
	handleScroll: () => void;
}

/** 行顶偏移前缀：offsets[i] = 行 i 距内容顶的距离（行高含其后的行间 gap），offsets[len] 供尾部 spacer 收尾。 */
export function rowOffsets(messages: ChatMessage[], heights: Map<string, number>, gap: number): number[] {
	const offsets = new Array<number>(messages.length + 1);
	let top = 0;
	for (const [index, message] of messages.entries()) {
		offsets[index] = top;
		top += (heights.get(message.id) ?? ROW_HEIGHT_ESTIMATE) + gap;
	}
	offsets[messages.length] = top;
	return offsets;
}

/** 视口覆盖的行窗口（上下各扩 overscan）：start=首个底边越过视口顶的行，end=首个顶边越出视口底的行。 */
export function windowSlice(offsets: readonly number[], top: number, viewportHeight: number): VirtualSlice {
	const len = offsets.length - 1;
	let low = 0;
	let high = len;
	while (low < high) {
		const mid = (low + high) >> 1;
		if ((offsets[mid + 1] ?? 0) <= top) low = mid + 1;
		else high = mid;
	}
	const start = Math.max(0, low - VIRTUAL_OVERSCAN);
	const bottom = top + viewportHeight;
	low = 0;
	high = len;
	while (low < high) {
		const mid = (low + high) >> 1;
		if ((offsets[mid] ?? 0) < bottom) low = mid + 1;
		else high = mid;
	}
	return { start, end: Math.min(len, low + VIRTUAL_OVERSCAN) };
}

/** 行高实测观察器：高度回写缓存；视口上方的行修正会推移下方内容，同步补偿 scrollTop。 */
function createRowHeightObserver(
	viewportRef: RefObject<HTMLElement | null>,
	heightsRef: RefObject<Map<string, number>>,
	scrollAnimRef: RefObject<number>,
	onHeightsChanged: () => void,
): ResizeObserver | null {
	if (typeof ResizeObserver === "undefined") return null;
	return new ResizeObserver((entries) => {
		const viewport = viewportRef.current;
		if (!viewport) return;
		const heights = heightsRef.current;
		// 缓动帧按实测位置重算终点，期间只记录高度，避免两处同时写 scrollTop。
		const viewportTop = scrollAnimRef.current ? null : viewport.getBoundingClientRect().top;
		let changed = false;
		for (const entry of entries) {
			changed = applyMeasuredHeight(entry.target as HTMLElement, heights, viewport, viewportTop) || changed;
		}
		if (changed) onHeightsChanged();
	});
}

/** 单行实测回写：返回高度是否变化；视口上方的行修正会把下方内容整体推移，补偿 scrollTop 保住阅读位置。 */
function applyMeasuredHeight(
	row: HTMLElement,
	heights: Map<string, number>,
	viewport: HTMLElement,
	viewportTop: number | null,
): boolean {
	const id = row.dataset.kitVirtualId;
	if (!id) return false;
	const height = row.offsetHeight;
	const previous = heights.get(id) ?? ROW_HEIGHT_ESTIMATE;
	if (height === previous) return false;
	if (viewportTop !== null && row.getBoundingClientRect().bottom <= viewportTop)
		viewport.scrollTop += height - previous;
	heights.set(id, height);
	return true;
}

/** 窗口推导：由消息、行高缓存与布局几何算出行顶前缀、渲染切片与两侧 spacer 高度。 */
function deriveVirtualWindow(
	offsets: number[],
	layout: { top: number; viewport: number; gap: number } | null,
): { offsets: number[]; slice: VirtualSlice; topPad: number; bottomPad: number } {
	const gap = layout?.gap ?? 0;
	const count = offsets.length - 1;
	const slice = layout
		? windowSlice(offsets, layout.top, layout.viewport)
		: { start: Math.max(0, count - INITIAL_WINDOW), end: count };
	const topPad = slice.start > 0 ? Math.max(0, (offsets[slice.start] ?? 0) - gap) : 0;
	const bottomPad = slice.end < count ? Math.max(0, (offsets[count] ?? 0) - (offsets[slice.end] ?? 0) - gap) : 0;
	return { offsets, slice, topPad, bottomPad };
}

/** 分窗渲染状态：超过阈值条消息才启用（以下与整体渲染完全一致）。
 * 实测行高缓存 + 视口位置推导渲染窗口；视口上方行的高度修正会推移下方内容，
 * 实测回写时同步补偿 scrollTop 保住阅读位置。会话切换（scrollKey 变化）清缓存回底部初始窗。 */
export function useVirtualMessages({
	messages,
	viewportRef,
	contentRef,
	scrollAnimRef,
	scrollKey,
	virtualize,
}: {
	messages: ChatMessage[];
	viewportRef: RefObject<HTMLElement | null>;
	contentRef: RefObject<HTMLDivElement | null>;
	scrollAnimRef: RefObject<number>;
	scrollKey: string | null | undefined;
	virtualize: boolean;
}): VirtualRowsState {
	const enabled = virtualize && messages.length > VIRTUALIZE_THRESHOLD;
	const heightsRef = useRef(new Map<string, number>());
	const elementByIdRef = useRef(new Map<string, HTMLElement>());
	const observerRef = useRef<ResizeObserver | null>(null);
	const offsetsRef = useRef<number[] | null>(null);
	const [layout, setLayout] = useState<{ top: number; viewport: number; gap: number; revision: number } | null>(null);
	const revisionRef = useRef(0);
	const frameRef = useRef(0);

	const scheduleLayout = useCallback(() => {
		if (!enabled || frameRef.current) return;
		frameRef.current = requestAnimationFrame(() => {
			frameRef.current = 0;
			const viewport = viewportRef.current;
			// 隐藏容器（clientHeight 0）不产出布局，保留上一次窗口等重新显示。
			if (!viewport || viewport.clientHeight === 0) return;
			const gap = contentRef.current ? Number.parseFloat(getComputedStyle(contentRef.current).rowGap) || 0 : 0;
			const top = viewport.scrollTop;
			const height = viewport.clientHeight;
			const revision = revisionRef.current;
			setLayout((previous) =>
				previous?.top === top && previous.viewport === height && previous.gap === gap && previous.revision === revision
					? previous
					: { top, viewport: height, gap, revision },
			);
		});
	}, [contentRef, enabled, viewportRef]);

	// 会话切换（render 期派生重置）：行高与别的会话无关，整体作废。
	const previousScrollKeyRef = useRef(scrollKey);
	if (scrollKey !== previousScrollKeyRef.current) {
		previousScrollKeyRef.current = scrollKey;
		heightsRef.current.clear();
	}

	// 非分窗时这些行已按真实高度参与布局。跨阈值时不能再把它们当作估算占位来补偿。
	const previousRows = useRef<{ key: typeof scrollKey; ids: Set<string> } | null>(null);
	useLayoutEffect(() => {
		const previous = previousRows.current;
		previousRows.current = !enabled && virtualize ? { key: scrollKey, ids: new Set(messages.map((m) => m.id)) } : null;
		if (!enabled || !previous || previous.key !== scrollKey) return;
		for (const id of previous.ids) {
			const height = elementByIdRef.current.get(id)?.offsetHeight;
			if (height) heightsRef.current.set(id, height);
		}
		revisionRef.current++;
		scheduleLayout();
	}, [enabled, messages, scheduleLayout, scrollKey, virtualize]);

	const measureRow = useCallback(
		(id: string, element: HTMLElement | null) => {
			if (!enabled) return;
			if (!observerRef.current && element)
				observerRef.current = createRowHeightObserver(viewportRef, heightsRef, scrollAnimRef, () => {
					revisionRef.current += 1;
					scheduleLayout();
				});
			const previousElement = elementByIdRef.current.get(id);
			if (previousElement && previousElement !== element) {
				observerRef.current?.unobserve(previousElement);
				elementByIdRef.current.delete(id);
			}
			if (!element) return;
			element.dataset.kitVirtualId = id;
			elementByIdRef.current.set(id, element);
			observerRef.current?.observe(element);
			scheduleLayout();
		},
		[enabled, scheduleLayout, scrollAnimRef, viewportRef],
	);

	useEffect(() => {
		if (!enabled) return;
		scheduleLayout();
		const viewport = viewportRef.current;
		if (!viewport || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(scheduleLayout);
		observer.observe(viewport);
		return () => observer.disconnect();
	}, [enabled, scheduleLayout, viewportRef]);

	useEffect(
		() => () => {
			if (frameRef.current) cancelAnimationFrame(frameRef.current);
			frameRef.current = 0;
			observerRef.current?.disconnect();
			observerRef.current = null;
			heightsRef.current.clear();
			elementByIdRef.current.clear();
		},
		[],
	);

	// 未启用时 slice 为 null：MessageRows 走整体渲染路径；启用但布局未就绪时按末窗推导。
	const gap = layout?.gap ?? 0;
	// 滚动只改变可见窗口。行高变化、切会话或收到新快照时重新计算偏移。
	// biome-ignore lint/correctness/useExhaustiveDependencies: revision 和 scrollKey 分别使行高实测和会话缓存失效。
	const offsets = useMemo(
		() => (enabled ? rowOffsets(messages, heightsRef.current, gap) : null),
		[enabled, messages, gap, layout?.revision, scrollKey],
	);
	const derived = offsets ? deriveVirtualWindow(offsets, layout) : null;
	offsetsRef.current = derived?.offsets ?? null;
	return {
		enabled,
		slice: derived?.slice ?? null,
		topPad: derived?.topPad ?? 0,
		bottomPad: derived?.bottomPad ?? 0,
		offsetsRef,
		measureRow,
		handleScroll: scheduleLayout,
	};
}

export function MeasuredRow({
	id,
	measureRow,
	children,
}: {
	id: string;
	measureRow: VirtualRowsState["measureRow"];
	children: ReactNode;
}) {
	// 累计快照会重建 message 对象。仅当行身份变化或移出窗口时重新绑定观察器。
	const ref = useCallback((element: HTMLDivElement | null) => measureRow(id, element), [id, measureRow]);
	return <div ref={ref}>{children}</div>;
}
