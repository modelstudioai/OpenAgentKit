import { useState } from "react";
import { ChevronRightIcon, CircleCheckFilledIcon, InfoIcon } from "../../icons/index.tsx";
import { resolveStrings, useKitLocale } from "../../kit-i18n/index.ts";
import { Markdown } from "../../markdown/index.tsx";
import { ProcessDots, ProcessSpinner } from "../step/index.tsx";
import reasoningBlockStrings, { type ReasoningBlockStrings } from "./strings.ts";
import { thinkingActiveUrl } from "./thinking-active-src.ts";

/** 思考中动效图标（bfal 稿同款 APNG 动图）：加载失败或 prefers-reduced-motion 时回落静态旋转环。 */
function ThinkingActiveIcon() {
	const [failed, setFailed] = useState(false);
	if (failed) return <ProcessSpinner className="size-5 text-[var(--kit-thinking)]" />;
	return (
		<>
			<img
				src={thinkingActiveUrl}
				alt=""
				width={20}
				height={20}
				className="size-5 motion-reduce:hidden"
				onError={() => setFailed(true)}
			/>
			<ProcessSpinner className="hidden size-5 text-[var(--kit-thinking)] motion-reduce:block" />
		</>
	);
}

/**
 * 深度思考卡（bfal 稿 thinking-collapse）：浅底圆角面板，头部状态图标 + 标题 + 独立展开按钮，
 * 内容走 Markdown thinking 变体（13/20 弱化、H2 分隔线）。流式与有文本默认展开，
 * 属性值不变时保留用户手动展开/收起。思考中图标为稿同款 APNG 动图（随包分发）。
 */
export function ReasoningBlock({
	text,
	status,
	className,
	contentMaxHeight = "max-h-80",
	strings: stringsOverride,
}: {
	text: string;
	status?: "streaming" | "done" | "failed" | "interrupted";
	/** 追加到卡片根节点（details）的工具类。 */
	className?: string;
	/** 展开内容区的限高工具类（默认 max-h-80：超长内容卡内滚动，不撑开页面）；
	 * 传入即整体替换默认值，传 "max-h-none" 取消限高。 */
	contentMaxHeight?: string;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<ReasoningBlockStrings>;
}) {
	const strings = resolveStrings(reasoningBlockStrings, useKitLocale(), stringsOverride);
	const streaming = status === "streaming";
	const label = status === "failed" ? strings.failed : status === "interrupted" ? strings.interrupted : strings.label;
	const open = streaming || Boolean(text);
	return (
		<details
			open={open}
			aria-label={strings.aria}
			className={`kit-collapse group/reasoning min-w-0 overflow-hidden rounded-[var(--kit-radius-panel)] bg-[var(--kit-thinking-bg)] text-[length:var(--kit-text-base)] animate-[var(--kit-animate-in)] ${className}`}
		>
			<summary className="flex min-w-0 cursor-pointer list-none items-center justify-between gap-2 px-2 py-1 select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)] [&::-webkit-details-marker]:hidden">
				<span className="inline-flex min-h-8 min-w-0 items-center">
					<span className="flex size-6 shrink-0 items-center justify-center">
						{streaming ? (
							<ThinkingActiveIcon />
						) : status === "failed" ? (
							<svg
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="2.5"
								aria-hidden="true"
								className="size-5 shrink-0 text-[var(--kit-danger)]"
							>
								<path strokeLinecap="round" d="M6 6l12 12M18 6 6 18" />
							</svg>
						) : status === "interrupted" ? (
							<InfoIcon size={16} className="shrink-0 text-[var(--kit-fg-muted)]" />
						) : (
							// bfal 稿完成态为实心黑圆（workspace 主文字色），非成功绿。
							<CircleCheckFilledIcon size={16} className="shrink-0 text-[var(--kit-fg)]" />
						)}
					</span>
					<span className="ml-1 min-w-0 leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)] [overflow-wrap:anywhere]">
						{label}
						{streaming ? <ProcessDots /> : null}
					</span>
				</span>
				<span className="flex size-6 shrink-0 items-center justify-center rounded-full text-[var(--kit-fg-muted)] transition-colors hover:bg-[var(--kit-bg-subtle)]">
					{/* 折叠标记与执行区语言一致（组头/步骤行同款）：收起朝右、展开旋转 90° 朝下。 */}
					<ChevronRightIcon className="size-4 shrink-0 text-[var(--kit-fg)] transition-transform duration-[var(--kit-duration-fast)] group-open/reasoning:rotate-90 motion-reduce:transition-none" />
				</span>
			</summary>
			{/* 与工具参数、结果的内容边线对齐。 */}
			<div
				className={`min-w-0 overflow-y-auto px-3 pb-3 [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--kit-scrollbar-thumb)] ${contentMaxHeight}`}
			>
				<Markdown variant="thinking">{text}</Markdown>
			</div>
		</details>
	);
}
