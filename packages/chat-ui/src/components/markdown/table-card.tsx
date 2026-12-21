import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import markdownStrings from "./strings.ts";

/** 判定滚动到边的容差，规避亚像素误差导致渐隐在边缘闪烁。 */
const EDGE_TOLERANCE_PX = 1;

/**
 * Markdown 表格容器：正文给「表格」标题卡，宽于卡片时头部出横滚提示、内容区左右渐隐、
 * 滚动条加粗加深；bare（思考区）退化为按内容收缩的裸表：无标题栏、无外框（bfal 稿）。
 */
export function MarkdownTableCard({ children, bare = false }: { children?: ReactNode; bare?: boolean }) {
	const strings = resolveStrings(markdownStrings, useKitLocale());
	const wrapRef = useRef<HTMLDivElement>(null);
	const [canScrollLeft, setCanScrollLeft] = useState(false);
	const [canScrollRight, setCanScrollRight] = useState(false);

	const syncScrollState = useCallback(() => {
		const wrap = wrapRef.current;
		if (!wrap) return;
		const { scrollLeft, scrollWidth, clientWidth } = wrap;
		setCanScrollLeft(scrollLeft > EDGE_TOLERANCE_PX);
		setCanScrollRight(scrollLeft + clientWidth < scrollWidth - EDGE_TOLERANCE_PX);
	}, []);

	useEffect(() => {
		const wrap = wrapRef.current;
		if (!wrap) return;
		syncScrollState();
		wrap.addEventListener("scroll", syncScrollState, { passive: true });
		// 流式输出中列数/内容持续变化，容器或表格尺寸变化时也需重新判定。
		const observer = new ResizeObserver(syncScrollState);
		observer.observe(wrap);
		const table = wrap.firstElementChild;
		if (table) observer.observe(table);
		return () => {
			wrap.removeEventListener("scroll", syncScrollState);
			observer.disconnect();
		};
	}, [syncScrollState]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: children 引用变化即流式追加行，ResizeObserver 覆盖不到 jsdom 等环境，需显式重算。
	useEffect(() => {
		syncScrollState();
	}, [children, syncScrollState]);

	const scrollable = canScrollLeft || canScrollRight;

	return (
		<section
			aria-label={strings.table}
			className={`w-max max-w-full overflow-hidden ${bare ? "rounded-[var(--kit-radius-sm)]" : "rounded-[var(--kit-radius-panel)] border border-[var(--kit-border)]"}`}
		>
			{bare ? null : (
				<header className="flex items-center gap-1 border-b border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] pt-1.5 pb-[5px] pl-[17px] pr-[11px]">
					<span className="min-w-0 flex-1 truncate pr-2.5 text-[length:var(--kit-text-base)] font-medium leading-[var(--kit-leading-label)] text-[var(--kit-fg)]">
						{strings.table}
					</span>
					{scrollable ? (
						<span className="shrink-0 text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]">
							{strings.scrollHint}
						</span>
					) : null}
				</header>
			)}
			<div className="relative">
				{/* 渐隐层挂在滚动容器外面，否则会跟着内容一起滚走。 */}
				<div
					aria-hidden="true"
					className={`pointer-events-none absolute inset-y-0 left-0 z-10 w-8 bg-linear-to-r from-[var(--kit-surface)] to-transparent transition-opacity duration-[var(--kit-duration-fast)] ${canScrollLeft ? "opacity-100" : "opacity-0"}`}
				/>
				<div
					aria-hidden="true"
					className={`pointer-events-none absolute inset-y-0 right-0 z-10 w-8 bg-linear-to-l from-[var(--kit-surface)] to-transparent transition-opacity duration-[var(--kit-duration-fast)] ${canScrollRight ? "opacity-100" : "opacity-0"}`}
				/>
				<div
					ref={wrapRef}
					// biome-ignore lint/a11y/noNoninteractiveTabindex: 横向滚动区域需要接收键盘焦点，让方向键可访问屏幕外的列。
					tabIndex={0}
					className="w-full overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)] [scrollbar-width:thin] [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[color-mix(in_srgb,var(--kit-fg-muted)_40%,transparent)]"
				>
					<table
						className={`border-collapse ${
							bare
								? "w-max text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] [&_th]:bg-[var(--kit-fill-subtle)] [&_th]:px-[9px] [&_th]:py-[7px] [&_td]:px-[9px] [&_td]:py-[7px]"
								: "w-auto max-w-none text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] [&_th]:px-4 [&_th]:py-2.5 [&_td]:px-4 [&_td]:py-2.5"
						} [&_thead_th]:border-t-0 [&_tr:first-child_th]:border-t-0`}
					>
						{children}
					</table>
				</div>
			</div>
		</section>
	);
}
