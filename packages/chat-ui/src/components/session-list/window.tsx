import type { SessionSummary } from "@openagentkit/sdk/protocol";
import { type ReactNode, type RefObject, useLayoutEffect, useMemo, useRef, useState } from "react";

const WINDOW_THRESHOLD = 40;
const INITIAL_ROWS = 24;
const OVERSCAN = 6;

interface SessionRange {
	start: number;
	end: number;
	stride: number;
}

/** 取实际行距，兼容宿主根字号、Tailwind 间距及行高 token 的变化。 */
function rowStride(list: HTMLElement) {
	const row =
		list.querySelector("[data-session-row] > button")?.parentElement ?? list.querySelector("[data-session-row]");
	if (!row) return 0;
	return row.getBoundingClientRect().height + (Number.parseFloat(getComputedStyle(row).marginBottom) || 0);
}

function windowRange(count: number, top: number, height: number, stride: number): SessionRange {
	// 列表整体在视口上下方时仍保留边缘行，Tab 可从相邻分区进入。
	const start = Math.max(0, Math.min(count, Math.floor(top / stride)) - OVERSCAN);
	const end = Math.min(count, Math.max(0, Math.ceil((top + height) / stride)) + OVERSCAN);
	return { start, end, stride };
}

function localTop(list: HTMLElement, viewport: HTMLElement) {
	return viewport === list
		? viewport.scrollTop
		: viewport.getBoundingClientRect().top + viewport.clientTop - list.getBoundingClientRect().top;
}

function observeSizes(list: HTMLElement, viewport: HTMLElement, resize: () => void) {
	if (typeof ResizeObserver === "undefined") return;
	const observer = new ResizeObserver(resize);
	observer.observe(viewport);
	// 前面一组展开或分页时，当前列表的高度和滚动区的高度都可能不变。
	if (viewport !== list) {
		for (const section of Array.from(viewport.children)) observer.observe(section);
	}
	return observer;
}

function applyRange(next: SessionRange) {
	return (prev: SessionRange) =>
		prev.start === next.start && prev.end === next.end && prev.stride === next.stride ? prev : next;
}

/** 打开深链或切换会话时只挪动目录自身；若分组仍在展开中，等容器变高后再补足。 */
function reveal(viewport: HTMLElement, top: number, index: number, stride: number, id: string | null) {
	const y = index * stride - top;
	const delta = y < 0 ? y : Math.max(0, y + stride - viewport.clientHeight);
	if (Math.abs(delta) < 1) return id;
	const target = viewport.scrollTop + delta;
	viewport.scrollTop = target;
	return Math.abs(viewport.scrollTop - target) < 1 ? id : null;
}

/** Tab 聚焦和鼠标打开菜单的行可能在滚动后离开窗口。保留最近的交互行，供菜单关闭时回焦。 */
function useInteractionRow(listRef: RefObject<HTMLElement | null>, virtual: boolean) {
	const [id, setId] = useState<string | null>(null);
	useLayoutEffect(() => {
		const list = listRef.current;
		if (!virtual || !list) return;
		const keep = (event: Event) => {
			if (!(event.target instanceof Element)) return;
			const row = event.target.closest<HTMLElement>("[data-session-row]");
			if (row) setId(row.dataset.sessionRow ?? null);
		};
		list.addEventListener("focusin", keep);
		list.addEventListener("pointerdown", keep, true);
		return () => {
			list.removeEventListener("focusin", keep);
			list.removeEventListener("pointerdown", keep, true);
		};
	}, [listRef, virtual]);
	return id;
}

/** 窗口外只保留选中、编辑和交互相关行。各段间隔独立占位。 */
function renderWindow(
	sessions: SessionSummary[],
	range: SessionRange,
	pinned: number[],
	render: (session: SessionSummary) => ReactNode,
) {
	const indexes = new Set(pinned);
	// 过滤后列表可能比旧窗口起点还短，至少保留一组可测量行。
	const start = Math.min(range.start, Math.max(0, sessions.length - OVERSCAN));
	for (let i = start; i < Math.min(range.end, sessions.length); i++) indexes.add(i);
	const nodes: ReactNode[] = [];
	let cursor = 0;
	const pad = (end: number) => {
		const height = (end - cursor) * range.stride;
		if (height > 0) {
			nodes.push(<div key={`gap:${sessions[cursor]?.session_id}`} aria-hidden="true" style={{ height }} />);
		}
	};
	for (const i of [...indexes].sort((a, b) => a - b)) {
		const session = sessions[i];
		if (!session) continue;
		pad(i);
		nodes.push(render(session));
		cursor = i + 1;
	}
	pad(sessions.length);
	return nodes;
}

function useSessionIndex(sessions: SessionSummary[], id?: string | null) {
	return useMemo(() => (id ? sessions.findIndex((row) => row.session_id === id) : -1), [sessions, id]);
}

/** 目录内各组共享外层滚动区，独立使用的 SessionList 则由 nav 自己滚动。 */
export function useSessionWindow({
	sessions,
	activeId,
	editingId,
	enabled,
}: {
	sessions: SessionSummary[];
	activeId: string | null;
	editingId?: string | null;
	enabled: boolean;
}) {
	const listRef = useRef<HTMLElement>(null);
	const located = useRef<string | null>(null);
	const count = sessions.length;
	const virtual = enabled && count > WINDOW_THRESHOLD;
	const interactionId = useInteractionRow(listRef, virtual);
	const active = useSessionIndex(sessions, enabled ? activeId : null);
	const editing = useSessionIndex(sessions, enabled ? editingId : null);
	const interaction = useSessionIndex(sessions, virtual ? interactionId : null);
	const index = editing >= 0 ? editing : active;
	const target = sessions[index]?.session_id ?? null;
	const [range, setRange] = useState<SessionRange>({ start: 0, end: INITIAL_ROWS, stride: 0 });

	useLayoutEffect(() => {
		const list = listRef.current;
		if (index < 0) located.current = null;
		if (!enabled || !list || (!virtual && index < 0)) return;
		const viewport = list.closest<HTMLElement>("[data-session-scroll]") ?? list;
		let stride = rowStride(list);
		let frame = 0;
		const sync = () => {
			frame = 0;
			if (!stride || !viewport.clientHeight) return;
			let top = localTop(list, viewport);
			// 首次测量后先让占位撑开真实高度，避免深链被首屏高度截断。
			const ready = !virtual || range.stride === stride;
			if (ready && index >= 0 && located.current !== target) {
				located.current = reveal(viewport, top, index, stride, target);
				top = localTop(list, viewport);
			}
			if (!virtual) return;
			setRange(applyRange(windowRange(count, top, viewport.clientHeight, stride)));
		};
		const schedule = () => {
			if (!frame) frame = requestAnimationFrame(sync);
		};
		sync();
		if (!virtual && located.current === target) return;
		const observer = observeSizes(list, viewport, () => {
			stride = rowStride(list);
			schedule();
		});
		viewport.addEventListener("scroll", schedule, { passive: true });
		return () => {
			observer?.disconnect();
			viewport.removeEventListener("scroll", schedule);
			if (frame) cancelAnimationFrame(frame);
		};
	}, [enabled, virtual, count, target, index, range.stride]);

	const renderRows = (render: (session: SessionSummary) => ReactNode) => {
		if (!virtual) return sessions.map(render);
		const pinned = [active, editing];
		// 焦点留在窗口外时，Tab 和 Shift+Tab 仍然应到相邻会话。
		if (interaction >= 0) pinned.push(interaction - 1, interaction, interaction + 1);
		return renderWindow(sessions, range, pinned, render);
	};
	return { listRef, renderRows };
}
