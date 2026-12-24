import type { ReactNode } from "react";
import { ChevronRightIcon } from "../../icons/index.tsx";

/** 空闲状态点（无生命周期的静态步骤）。 */
const DOT = "size-2 shrink-0 rounded-full";

function dotTone(state: "idle" | "done" | "failed"): string {
	switch (state) {
		case "done":
			return "bg-[var(--kit-success)]";
		case "failed":
			return "bg-[var(--kit-danger)]";
		default:
			return "bg-[var(--kit-border)]";
	}
}

/** 运行指示环：仅允许动态效果时旋转，减少动态效果偏好下保持静止。 */
export function ProcessSpinner({ className = "" }: { className?: string }) {
	return (
		<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={`motion-safe:animate-spin ${className}`}>
			<circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" opacity="0.2" />
			<path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
		</svg>
	);
}

/** 运行中文案后的动态省略号；每颗点错峰呼吸，减少动态效果偏好下为静态省略号。 */
export function ProcessDots() {
	return (
		<span aria-hidden="true" className="inline-flex tracking-[0.1em]">
			{[0, 160, 320].map((delay) => (
				<span key={delay} className="motion-safe:animate-pulse" style={{ animationDelay: `${delay}ms` }}>
					.
				</span>
			))}
		</span>
	);
}

/** 步骤状态图标：运行中指示环、完成对勾、失败叉，都缩进在时间线内侧。 */
function StepMarker({ state, className = "" }: { state: "idle" | "running" | "done" | "failed"; className?: string }) {
	if (state === "running")
		return <ProcessSpinner className={`size-3.5 shrink-0 text-[var(--kit-accent)] ${className}`} />;
	if (state === "done" || state === "failed")
		return (
			<svg
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth="2.5"
				aria-hidden="true"
				className={`size-3.5 shrink-0 ${state === "done" ? "text-[var(--kit-success)]" : "text-[var(--kit-danger)]"} ${className}`}
			>
				{state === "done" ? (
					<path strokeLinecap="round" strokeLinejoin="round" d="m5 13 4 4L19 7" />
				) : (
					<path strokeLinecap="round" d="M6 6l12 12M18 6 6 18" />
				)}
			</svg>
		);
	return <span aria-hidden="true" className={`${DOT} ${dotTone(state)} ${className}`} />;
}

/**
 * 执行过程中的状态行。有详情时默认收起，无详情时只展示状态。
 */
export function ProcessStep({
	verb,
	preview,
	status,
	state,
	ariaLabel,
	className = "",
	contentMaxHeight = "max-h-80",
	children,
}: {
	verb: ReactNode;
	/** 同一行露出的内容预览（如思考正文首行、工具操作对象）；超出截断。 */
	preview?: ReactNode;
	status?: string;
	state: "idle" | "running" | "done" | "failed";
	ariaLabel: string;
	/** 追加到步骤根节点的工具类。 */
	className?: string;
	/** 展开内容区的限高工具类，默认 max-h-80；传 "max-h-none" 取消限高。 */
	contentMaxHeight?: string;
	children?: ReactNode;
}) {
	const expandable = children != null;
	const showStatus = !expandable || state === "running" || state === "failed";
	const rootClass = `min-w-0 text-[length:var(--kit-text-label)] animate-[var(--kit-animate-in)] ${className}`;
	const rowClass =
		"flex min-w-0 items-center gap-2 rounded-[var(--kit-radius-sm)] px-2 py-1.5 text-[var(--kit-fg-muted)]";
	const row = (
		<>
			<StepMarker state={state} />
			<span className="min-w-0 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] text-[var(--kit-fg)] [overflow-wrap:anywhere]">
				{verb}
			</span>
			{preview ? (
				<span className="flex min-w-0 flex-1 items-baseline text-[var(--kit-fg-muted)]">
					<span className="min-w-0 flex-1 truncate">{preview}</span>
				</span>
			) : null}
			{showStatus && status ? (
				<span
					className={`ml-auto inline-flex shrink-0 items-center gap-1 text-[length:var(--kit-text-caption)] ${state === "failed" ? "text-[var(--kit-danger)]" : ""}`}
				>
					{status}
					{state === "running" ? <ProcessDots /> : null}
				</span>
			) : null}
		</>
	);
	if (!expandable) return <div className={`${rootClass} ${rowClass}`}>{row}</div>;
	return (
		<details aria-label={ariaLabel} className={`kit-collapse group/step ${rootClass}`}>
			<summary
				className={`${rowClass} cursor-pointer list-none transition-colors select-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] [&::-webkit-details-marker]:hidden`}
			>
				{row}
				<ChevronRightIcon className="size-4 shrink-0 text-[var(--kit-fg)] transition-transform group-open/step:rotate-90" />
			</summary>
			{/* 缩进 30px = 头部 8（px-2）+ 14（状态图标）+ 8（gap），展开正文与工具名文本左对齐。 */}
			<div
				className={`group-open/step:animate-[var(--kit-animate-expand)] mt-2 mb-3 ${contentMaxHeight} min-w-0 overflow-y-auto pr-2 ml-[30px]`}
			>
				{children}
			</div>
		</details>
	);
}

/** 值展示的 tint 块：标签与可选语言行进块内顶部（设计稿 312:14842 行距 16px），内容按 13/20 弱化排版；语义由调用方决定。 */
export function ProcessValue({ label, lang, children }: { label: string; lang?: string; children: ReactNode }) {
	return (
		<section className="min-w-0 rounded-[var(--kit-radius-panel)] bg-[var(--kit-bg-subtle)] px-5 pt-2 pb-4">
			<p className="mb-4 text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]">
				{label}
			</p>
			{lang ? (
				<p className="mb-4 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] font-medium text-[var(--kit-fg-muted)]">
					{lang}
				</p>
			) : null}
			{children}
		</section>
	);
}

export function ProcessValueCode({ text }: { text: string }) {
	return (
		<pre className="font-mono text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)] [overflow-wrap:anywhere] whitespace-pre-wrap">
			{text}
		</pre>
	);
}
