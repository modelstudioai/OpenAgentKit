import type { MessagePart } from "@openagentkit/sdk/messages";
import { useEffect, useState } from "react";
import { ChevronRightIcon } from "../../icons/index.tsx";
import { resolveStrings, useKitLocale } from "../../kit-i18n/index.ts";
import { ReasoningBlock } from "../reasoning-block/index.tsx";
import { ProcessDots } from "../step/index.tsx";
import { ToolCallCard } from "../tool-call-card/index.tsx";
import executionGroupStrings, { type ExecutionGroupStrings } from "./strings.ts";

type ProcessPart = Extract<MessagePart, { type: "reasoning" }> | Extract<MessagePart, { type: "tool" }>;

export type { ProcessPart };

export function isProcessPart(part: MessagePart): part is ProcessPart {
	return part.type === "reasoning" || part.type === "tool";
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

/**
 * 回合执行容器：把消息内连续的思考/工具分片折成一组，一次折叠收起全部执行痕迹。
 * 头部显示运行状态与耗时；步骤沿左侧竖线排成时间线。正文（text 分片）不属于容器。
 */
export function ExecutionGroup({
	parts,
	createdAt,
	messageStreaming = false,
	ended = false,
	className = "",
	strings: stringsOverride,
}: {
	parts: ProcessPart[];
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
	const strings = resolveStrings(executionGroupStrings, useKitLocale(), stringsOverride);
	const running = parts.some(
		(part) =>
			(part.type === "tool" && part.status === "running") || (part.type === "reasoning" && part.status === "streaming"),
	);
	const failed = parts.some(
		(part) =>
			(part.type === "tool" && part.status === "error") || (part.type === "reasoning" && part.status === "failed"),
	);
	const start = parts.find((part) => part.startedAt)?.startedAt ?? createdAt;
	const end = parts.reduce<number>((latest, part) => {
		if (part.type !== "tool" || !part.endedAt) return latest;
		const time = Date.parse(part.endedAt);
		return Number.isNaN(time) ? latest : Math.max(latest, time);
	}, 0);
	const elapsed = useElapsed(start, running, end > 0 ? new Date(end).toISOString() : undefined);
	const label = running ? strings.running : failed ? strings.failed : strings.done;
	// 运行中展开；消息流式期间仅最后一组保持展开（等待后续步骤，步骤间隙不抖动），
	// 被正文终结的组与消息完成后的所有组收起。属性值不变时保留用户手动展开/收起。
	const open = running || (messageStreaming && !ended);
	return (
		<details
			open={open}
			aria-label={strings.aria}
			className={`kit-collapse group/exec min-w-0 text-[length:var(--kit-text-label)] animate-[var(--kit-animate-in)] ${className}`}
		>
			<summary className="flex min-w-0 cursor-pointer list-none items-center gap-2 rounded-[var(--kit-radius-sm)] bg-[var(--kit-thinking-bg)] px-2 py-1.5 text-[var(--kit-fg-muted)] transition-colors select-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] [&::-webkit-details-marker]:hidden">
				<span className="inline-flex shrink-0 items-center gap-1 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)]">
					{running ? <span className="kit-shimmer-text">{label}</span> : label}
					{running ? <ProcessDots /> : null}
				</span>
				{elapsed ? (
					<span
						className={`shrink-0 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] tabular-nums ${running ? "kit-shimmer-text" : ""}`}
					>
						{elapsed}
					</span>
				) : null}
				{/* 折叠标记统一用 chevron-right 设计资产（自带 40% 墨色）：收起朝右、展开旋转 90° 朝下。 */}
				<ChevronRightIcon className="size-4 shrink-0 text-[var(--kit-fg)] transition-transform group-open/exec:rotate-90" />
			</summary>
			{/* 竖线占 32px 槽位贴槽右缘（设计稿 312:14842 rail），步骤行再缩进 8px 起排；
			    步骤间 8px，为消息块 16px 节奏的次级一档（思考卡与工具行裸叠会贴死）。 */}
			<div className="my-1 ml-8 space-y-2 border-l border-[var(--kit-border)] pl-2">
				{parts.map((part, index) =>
					part.type === "reasoning" ? (
						<ReasoningBlock key={part.id ?? `reasoning:${index}`} text={part.text} status={part.status} />
					) : (
						<ToolCallCard key={part.id ?? `tool:${part.toolId}:${index}`} part={part} />
					),
				)}
			</div>
		</details>
	);
}
