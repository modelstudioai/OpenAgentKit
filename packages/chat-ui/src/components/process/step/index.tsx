import { createContext, type ReactNode, useState } from "react";
import { ChevronRightIcon } from "../../icons/index.tsx";
import { withIdentifierBreaks } from "../../kit-i18n/index.ts";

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

/** 保留可检索的原文，首次打开步骤才为结构化结果创建高亮节点。 */
export const StepVisited = createContext(false);

/** 执行过程中的状态行。有详情时默认收起，无详情时只展示状态。 */
export function ProcessStep({
	verb,
	source,
	preview,
	status,
	state,
	ariaLabel,
	className = "",
	contentMaxHeight = "max-h-80",
	children,
}: {
	verb: ReactNode;
	source?: { kind: "local" | "cloud"; label: string };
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
	const [visited, setVisited] = useState(false);
	const expandable = children != null;
	const showStatus = !expandable || state !== "done";
	// 状态文案与展开箭头都用 ml-auto 时，flex 会把剩余空间平分到两个 auto margin，
	// 无 preview 徽标的行（如缺 command 的 bash）状态会被顶到行中央；同一行只留一个 ml-auto。
	const hasStatus = showStatus && Boolean(status);
	const rootClass = `min-w-0 text-[length:var(--kit-text-label)] animate-[var(--kit-animate-in)] ${className}`;
	// 长工具名可能换行，状态图标、状态文案与展开箭头始终以第一行的行高为准。
	const rowClass =
		"flex min-w-0 items-start gap-1.5 leading-[var(--kit-leading-label)] sm:gap-2 rounded-[var(--kit-radius-sm)] px-2 py-1.5 text-[var(--kit-fg-muted)]";
	const row = (
		<>
			<span className="grid h-[var(--kit-leading-label)] shrink-0 place-items-center">
				<StepMarker state={state} />
			</span>
			{source && (
				<span
					data-tool-source={source.kind}
					className="shrink-0 self-center rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] px-1.5 text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] font-medium text-[var(--kit-fg-muted)] data-[tool-source=local]:bg-[var(--kit-user-bubble)] data-[tool-source=local]:text-[var(--kit-accent)]"
				>
					{source.label}
				</span>
			)}
			<span
				title={typeof verb === "string" ? verb : undefined}
				className="min-w-0 truncate text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] text-[var(--kit-fg)] [overflow-wrap:anywhere] group-open/step:whitespace-normal group-open/step:text-pretty"
			>
				{typeof verb === "string" ? withIdentifierBreaks(verb) : verb}
			</span>
			{preview ? (
				<span
					title={typeof preview === "string" ? preview : undefined}
					className="min-w-0 flex-1 truncate text-[var(--kit-fg-muted)]"
				>
					{preview}
				</span>
			) : null}
			{hasStatus ? (
				<span
					className={`ml-auto inline-flex shrink-0 items-center gap-1 text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-label)] ${state === "failed" ? "text-[var(--kit-danger)]" : ""}`}
				>
					{status}
					{state === "running" ? <ProcessDots /> : null}
				</span>
			) : null}
		</>
	);
	if (!expandable) return <div className={`${rootClass} ${rowClass}`}>{row}</div>;
	return (
		<details
			aria-label={ariaLabel}
			className={`kit-collapse group/step ${rootClass}`}
			onToggle={(event) => {
				if (event.currentTarget.open) setVisited(true);
			}}
		>
			<summary
				className={`${rowClass} cursor-pointer list-none transition-colors select-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] [&::-webkit-details-marker]:hidden`}
			>
				{row}
				<span className={`${hasStatus ? "" : "ml-auto "}grid h-[var(--kit-leading-label)] shrink-0 place-items-center`}>
					<ChevronRightIcon className="size-4 shrink-0 text-[var(--kit-fg)] transition-transform duration-[var(--kit-duration-fast)] group-open/step:rotate-90 motion-reduce:transition-none" />
				</span>
			</summary>
			{/* 详情与思考卡同宽，避免在时间线内再缩进一层。 */}
			<div
				className={`group-open/step:animate-[var(--kit-animate-expand)] my-1 ${contentMaxHeight} min-w-0 overflow-y-auto [scrollbar-width:thin]`}
			>
				<StepVisited.Provider value={visited}>{children}</StepVisited.Provider>
			</div>
		</details>
	);
}

/** 参数与结果各自成块，语言标识与标题同行，给实际内容保留高度。 */
export function ProcessValue({ label, lang, children }: { label: string; lang?: string; children: ReactNode }) {
	return (
		<section className="min-w-0 rounded-[var(--kit-radius-panel)] bg-[var(--kit-bg-subtle)] px-3 py-2.5">
			<div className="mb-1.5 flex items-center justify-between gap-2 text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]">
				<span className="font-medium">{label}</span>
				{lang ? <span className="font-mono uppercase">{lang}</span> : null}
			</div>
			{children}
		</section>
	);
}

export function ProcessValueCode({ text }: { text: string }) {
	return (
		<pre className="font-mono text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg)] [overflow-wrap:anywhere] whitespace-pre-wrap">
			{text}
		</pre>
	);
}
