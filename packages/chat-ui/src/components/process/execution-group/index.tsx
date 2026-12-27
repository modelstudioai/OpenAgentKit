import type { MessagePart } from "@openagentkit/sdk/messages";
import { useEffect, useState } from "react";
import { ChevronRightIcon } from "../../icons/index.tsx";
import { resolveStrings, useKitLocale } from "../../kit-i18n/index.ts";
import { ReasoningBlock } from "../reasoning-block/index.tsx";
import { ProcessDots } from "../step/index.tsx";
import { ToolCallCard } from "../tool-call-card/index.tsx";
import { sourceSummary, toolSummaryStrings } from "../tool-summary/index.ts";
import {
	compactArrow,
	compactDuration,
	compactSteps,
	compactSummary,
	compactTrigger,
	reasoningKey,
	type ToolWaits,
	waitLabel,
} from "./compact.ts";
import executionGroupStrings, { type ExecutionGroupStrings } from "./strings.ts";

type ProcessPart = Extract<MessagePart, { type: "reasoning" }> | Extract<MessagePart, { type: "tool" }>;

export type { ProcessPart };

export function isProcessPart(part: MessagePart): part is ProcessPart {
	return part.type === "reasoning" || part.type === "tool";
}

function executionState(parts: ProcessPart[]) {
	let state: "done" | "failed" | "interrupted" = "done";
	for (const part of parts) {
		if (part.status === "running" || part.status === "streaming") return "running";
		if (part.status === "error" || part.status === "failed") state = "failed";
		if (part.status === "interrupted" && state === "done") state = "interrupted";
	}
	return state;
}

function formatDuration(ms: number): string {
	const total = Math.max(0, Math.floor(ms / 1000));
	if (total < 60) return `${total}s`;
	const minutes = Math.floor(total / 60);
	if (minutes < 60) return `${minutes}m${total % 60}s`;
	return `${Math.floor(minutes / 60)}h${minutes % 60}m`;
}

/** 运行中每秒重算；完成后用结束时间戳定格。缺时间戳（旧数据/手构消息）不显示时长。 */
function useElapsed(start?: string, running = false, end?: string): string | null {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!running || !start) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [running, start]);
	if (!start) return null;
	const from = Date.parse(start);
	if (Number.isNaN(from)) return null;
	const to = running ? now : end ? Date.parse(end) : Number.NaN;
	if (Number.isNaN(to)) return null;
	return formatDuration(to - from);
}

function useGroupElapsed(parts: ProcessPart[], createdAt: string | undefined, running: boolean) {
	const start = parts.find((part) => part.startedAt)?.startedAt ?? createdAt;
	const end = parts.reduce<number>((latest, part) => {
		if (part.type !== "tool" || !part.endedAt) return latest;
		const time = Date.parse(part.endedAt);
		return Number.isNaN(time) ? latest : Math.max(latest, time);
	}, 0);
	return useElapsed(start, running, end > 0 ? new Date(end).toISOString() : undefined);
}

function CompactSummary({ brief, sources }: { brief: ReturnType<typeof compactSummary>; sources: string }) {
	return (
		<summary className={compactTrigger}>
			<span
				data-source-summary={brief.includesSources ? "" : undefined}
				className={brief.failed ? "text-[var(--kit-danger)]" : undefined}
			>
				{brief.label}
			</span>
			{!brief.includesSources && sources && (
				<span data-source-summary="" className="min-w-0 truncate group-open/exec:hidden">
					{sources}
				</span>
			)}
			<ChevronRightIcon className={compactArrow} />
		</summary>
	);
}

function DetailedSummary({
	state,
	label,
	sources,
	elapsed,
}: {
	state: ReturnType<typeof executionState>;
	label: string;
	sources: string;
	elapsed: string | null;
}) {
	const running = state === "running";
	return (
		<summary className="flex w-fit max-w-full cursor-pointer list-none items-center gap-2 rounded-[var(--kit-radius-sm)] bg-[var(--kit-thinking-bg)] -ml-1 py-1 pl-1 pr-2 text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] motion-reduce:transition-none select-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] [&::-webkit-details-marker]:hidden">
			<ChevronRightIcon className="mx-1 size-4 shrink-0 text-[var(--kit-fg)] transition-transform duration-[var(--kit-duration-fast)] group-open/exec:rotate-90 motion-reduce:transition-none" />
			<span
				className={`inline-flex shrink-0 items-center gap-1 leading-[var(--kit-leading-label)] ${state === "failed" ? "text-[var(--kit-danger)]" : ""}`}
			>
				{running ? <span className="kit-shimmer-text">{label}</span> : label}
				{running ? <ProcessDots /> : null}
			</span>
			{sources && (
				<span
					data-source-summary=""
					className="min-w-0 truncate text-[length:var(--kit-text-caption)] font-medium text-[var(--kit-fg)] group-open/exec:hidden"
				>
					{sources}
				</span>
			)}
			{elapsed ? (
				<span
					className={`shrink-0 text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] tabular-nums ${running ? "kit-shimmer-text" : ""}`}
				>
					{elapsed}
				</span>
			) : null}
		</summary>
	);
}

/**
 * 回合执行容器：把消息内连续的思考/工具分片折成一组，一次折叠收起全部执行痕迹。
 * 头部显示运行状态与耗时；步骤沿左侧竖线排成时间线。正文（text 分片）不属于容器。
 */
export function ExecutionGroup({
	parts: inputParts,
	processDisplay,
	toolWaits,
	createdAt,
	messageStreaming = false,
	ended = false,
	className = "",
	strings: stringsOverride,
}: {
	parts: ProcessPart[];
	processDisplay?: "detailed" | "compact";
	toolWaits?: ToolWaits;
	createdAt?: string;
	/** 所属消息仍在流式输出：最后一组保持展开等待后续步骤，已结束的组照常收起。 */
	messageStreaming?: boolean;
	/** 本组之后已出现正文等分片，说明该轮执行已结束，流式期间也收起。 */
	ended?: boolean;
	/** 追加到容器根节点（details）的工具类。 */
	className?: string;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<ExecutionGroupStrings>;
}) {
	const locale = useKitLocale();
	const strings = resolveStrings<Required<ExecutionGroupStrings>>(executionGroupStrings, locale, stringsOverride);
	const parts = processDisplay === "compact" ? compactSteps(inputParts, ended) : inputParts;
	const sources = sourceSummary(parts, toolSummaryStrings[locale]);
	const state = executionState(parts);
	const running = state === "running";
	const [expanded, setExpanded] = useState(false);
	useEffect(() => {
		if (processDisplay !== "compact") setExpanded(false);
	}, [processDisplay]);
	const brief =
		processDisplay === "compact"
			? compactSummary(parts, strings, messageStreaming && !ended, toolWaits, toolSummaryStrings[locale].source)
			: null;
	const elapsed = useGroupElapsed(parts, createdAt, running && (!brief || expanded));
	const label = strings[state];
	// 运行中展开；消息流式期间仅最后一组保持展开（等待后续步骤，步骤间隙不抖动），
	// 被正文终结的组与消息完成后的所有组收起。属性值不变时保留用户手动展开/收起。
	const open = running || (messageStreaming && !ended);
	return (
		<details
			key={brief ? "compact" : "detailed"}
			open={brief ? undefined : open}
			onToggle={brief ? (event) => setExpanded(event.currentTarget.open) : undefined}
			aria-label={strings.aria}
			className={`kit-collapse group/exec min-w-0 text-[length:var(--kit-text-label)] animate-[var(--kit-animate-in)] ${className}`}
		>
			{brief ? (
				<CompactSummary brief={brief} sources={sources} />
			) : (
				<DetailedSummary state={state} label={label} sources={sources} elapsed={elapsed} />
			)}
			{/* 竖线对齐头像和展开箭头的中线，详情与摘要共享同一列。 */}
			<div className="my-1 ml-3 space-y-1 border-l border-[var(--kit-border)] pl-3">
				{brief && elapsed && <span className={compactDuration}>{elapsed}</span>}
				{parts.map((part, index) =>
					part.type === "reasoning" ? (
						<ReasoningBlock key={reasoningKey(part, parts[index - 1])} text={part.text} status={part.status} />
					) : (
						<ToolCallCard
							key={part.id ?? part.toolId}
							part={part}
							waitingLabel={brief ? waitLabel(part, strings, toolWaits) : undefined}
						/>
					),
				)}
			</div>
		</details>
	);
}
