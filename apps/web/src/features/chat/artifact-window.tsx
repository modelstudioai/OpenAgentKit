import type { ArtifactDescriptor } from "@openagentkit/sdk/protocol";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";

const THRESHOLD = 40;
const OVERSCAN = 6;

interface RowRange {
	start: number;
	end: number;
	height: number;
}

/** 产物和前面的分区共用面板滚动区。取实际行高，兼容根字号和缩放变化。 */
function useArtifactRange(count: number) {
	const ref = useRef<HTMLUListElement>(null);
	const [range, setRange] = useState<RowRange | null>({ start: 0, end: 24, height: 0 });
	useLayoutEffect(() => {
		const list = ref.current;
		if (!list || count <= THRESHOLD) return;
		const viewport = list.closest<HTMLElement>("[data-kit-aside-scroll]");
		if (!viewport) {
			setRange(null);
			return;
		}
		const section = list.closest("details");
		let frame = 0;
		const sync = () => {
			frame = 0;
			if (section && !section.open) return;
			const height = list.querySelector("li:not([aria-hidden])")?.getBoundingClientRect().height;
			if (!height || !viewport.clientHeight) return;
			const top = viewport.getBoundingClientRect().top + viewport.clientTop - list.getBoundingClientRect().top;
			const start = Math.max(0, Math.min(count, Math.floor(top / height)) - OVERSCAN);
			const end = Math.min(count, Math.max(0, Math.ceil((top + viewport.clientHeight) / height)) + OVERSCAN);
			setRange((prev) =>
				prev?.start === start && prev.end === end && prev.height === height ? prev : { start, end, height },
			);
		};
		const schedule = () => {
			if (!frame) frame = requestAnimationFrame(sync);
		};
		const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
		// 前置分区可能异步插入、折叠或换行，列表自身高度不一定变。
		const observeSections = () => {
			sizes?.disconnect();
			sizes?.observe(viewport);
			sizes?.observe(list);
			for (const child of viewport.children) sizes?.observe(child);
		};
		const sections = new MutationObserver(() => {
			observeSections();
			schedule();
		});
		sections.observe(viewport, { childList: true });
		observeSections();
		viewport.addEventListener("scroll", schedule, { passive: true });
		viewport.addEventListener("toggle", schedule, true);
		sync();
		return () => {
			sizes?.disconnect();
			sections.disconnect();
			viewport.removeEventListener("scroll", schedule);
			viewport.removeEventListener("toggle", schedule, true);
			if (frame) cancelAnimationFrame(frame);
		};
	}, [count]);
	return { ref, range: count > THRESHOLD ? range : null };
}

export function ArtifactWindow({
	artifacts,
	children,
}: {
	artifacts: ArtifactDescriptor[];
	children: (artifact: ArtifactDescriptor) => ReactNode;
}) {
	const count = artifacts.length;
	const { ref, range } = useArtifactRange(count);
	const [focused, setFocused] = useState<string | null>(null);
	const focusIndex = useMemo(
		() => (focused === null ? -1 : artifacts.findIndex((file) => file.file_id === focused)),
		[artifacts, focused],
	);
	const rows: ReactNode[] = [];
	let cursor = 0;
	const gap = (end: number) => {
		if (!range?.height || cursor >= end) return;
		rows.push(
			<li
				key={`gap:${artifacts[cursor]?.file_id}`}
				aria-hidden="true"
				style={{ height: (end - cursor) * range.height }}
			/>,
		);
	};
	const append = (start: number, end: number) => {
		gap(start);
		for (let i = Math.max(cursor, start); i < Math.min(count, end); i++) {
			const file = artifacts[i]!;
			rows.push(
				<li
					key={`file:${file.file_id}`}
					aria-posinset={i + 1}
					aria-setsize={count}
					onFocus={() => setFocused(file.file_id)}
				>
					{children(file)}
				</li>,
			);
			cursor = i + 1;
		}
	};
	// 远离焦点滚动时仍保留该行及相邻项，Tab / Shift+Tab 可沿原始顺序继续。
	const start = range ? Math.min(range.start, count - OVERSCAN) : 0;
	if (focusIndex >= 0 && focusIndex <= start) append(focusIndex - 1, focusIndex + 2);
	append(start, range?.end ?? count);
	if (focusIndex > start) append(focusIndex - 1, focusIndex + 2);
	gap(count);
	return (
		<ul
			ref={ref}
			className="m-0 min-w-0 list-none p-0"
			onBlur={({ relatedTarget, currentTarget }) => {
				if (!(relatedTarget instanceof Node && currentTarget.contains(relatedTarget))) setFocused(null);
			}}
		>
			{rows}
		</ul>
	);
}
