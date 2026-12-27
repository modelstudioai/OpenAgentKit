import type { MessagePart } from "@openagentkit/sdk/messages";
import { computed, defineComponent, h, onScopeDispose, type PropType, ref, watch } from "vue";
import { resolveStrings, useKitLocale } from "../../kit-i18n/index.ts";
import { ReasoningBlock } from "../reasoning-block/index.ts";
import { ProcessDots, stepChevron } from "../step/index.ts";
import { ToolCallCard } from "../tool-call-card/index.ts";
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

export { type ExecutionGroupStrings, executionGroupStrings };

export type ProcessPart = Extract<MessagePart, { type: "reasoning" | "tool" }>;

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

/** 回合执行容器：连续的思考/工具分片折成一组，一次折叠收起全部执行痕迹。 */
export const ExecutionGroup = defineComponent({
	name: "ExecutionGroup",
	props: {
		processDisplay: { type: String as () => "detailed" | "compact", default: "detailed" },
		toolWaits: { type: Map as PropType<ToolWaits>, default: undefined },
		parts: { type: Array as () => ProcessPart[], required: true },
		createdAt: { type: String, default: undefined },
		messageStreaming: { type: Boolean, default: false },
		ended: { type: Boolean, default: false },
		className: { type: String, default: "" },
		strings: { type: Object as () => Partial<ExecutionGroupStrings>, default: undefined },
	},
	setup(props) {
		const now = ref(Date.now());
		const steps = computed(() =>
			props.processDisplay === "compact" ? compactSteps(props.parts, props.ended) : props.parts,
		);
		const expanded = ref(false);
		watch(
			() => props.processDisplay,
			() => {
				expanded.value = false;
			},
		);
		const running = computed(() =>
			steps.value.some(
				(part) =>
					(part.type === "tool" && part.status === "running") ||
					(part.type === "reasoning" && part.status === "streaming"),
			),
		);
		const failed = computed(() =>
			steps.value.some(
				(part) =>
					(part.type === "tool" && part.status === "error") || (part.type === "reasoning" && part.status === "failed"),
			),
		);
		let timer: ReturnType<typeof setInterval> | undefined;
		watch(
			() => running.value && (props.processDisplay !== "compact" || expanded.value),
			(on) => {
				if (timer) clearInterval(timer);
				timer = undefined;
				if (on) {
					now.value = Date.now();
					timer = setInterval(() => (now.value = Date.now()), 1000);
				}
			},
			{ immediate: true },
		);
		onScopeDispose(() => {
			if (timer) clearInterval(timer);
		});
		const elapsed = computed(() => {
			const start = steps.value.find((part) => part.startedAt)?.startedAt ?? props.createdAt;
			if (!start) return null;
			const from = Date.parse(start);
			if (Number.isNaN(from)) return null;
			const end = steps.value.reduce<number>((latest, part) => {
				if (part.type !== "tool" || !part.endedAt) return latest;
				const time = Date.parse(part.endedAt);
				return Number.isNaN(time) ? latest : Math.max(latest, time);
			}, 0);
			const to = running.value ? now.value : end > 0 ? end : Number.NaN;
			if (Number.isNaN(to)) return null;
			return formatDuration(to - from);
		});
		// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 执行容器按头部与时间线结构平铺，与 React 版保持同一阅读顺序
		return () => {
			const locale = useKitLocale();
			const strings = resolveStrings<Required<ExecutionGroupStrings>>(executionGroupStrings, locale, props.strings);
			const sources = sourceSummary(steps.value, toolSummaryStrings[locale]);
			const interrupted = steps.value.some((part) => part.type === "reasoning" && part.status === "interrupted");
			const label = running.value
				? strings.running
				: failed.value
					? strings.failed
					: interrupted
						? strings.interrupted
						: strings.done;
			const brief =
				props.processDisplay === "compact"
					? compactSummary(
							steps.value,
							strings,
							props.messageStreaming && !props.ended,
							props.toolWaits,
							toolSummaryStrings[locale].source,
						)
					: null;
			const open = running.value || (props.messageStreaming && !props.ended);
			return h(
				"details",
				{
					key: brief ? "compact" : "detailed",
					open: brief ? undefined : open,
					onToggle: brief
						? (event: Event) => {
								expanded.value = (event.currentTarget as HTMLDetailsElement).open;
							}
						: undefined,
					"aria-label": strings.aria,
					class: `kit-collapse group/exec min-w-0 text-[length:var(--kit-text-label)] animate-[var(--kit-animate-in)] ${props.className}`,
				},
				[
					brief
						? h("summary", { class: compactTrigger }, [
								h(
									"span",
									{
										"data-source-summary": brief.includesSources ? "" : undefined,
										class: brief.failed ? "text-[var(--kit-danger)]" : undefined,
									},
									brief.label,
								),
								!brief.includesSources && sources
									? h("span", { "data-source-summary": "", class: "min-w-0 truncate group-open/exec:hidden" }, sources)
									: null,
								stepChevron(compactArrow),
							])
						: h(
								"summary",
								{
									class:
										"flex w-fit max-w-full cursor-pointer list-none items-center gap-2 rounded-[var(--kit-radius-sm)] bg-[var(--kit-thinking-bg)] -ml-1 py-1 pl-1 pr-2 text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] motion-reduce:transition-none select-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] [&::-webkit-details-marker]:hidden",
								},
								[
									stepChevron("mx-1 group-open/exec:rotate-90"),
									h(
										"span",
										{
											class: `inline-flex shrink-0 items-center gap-1 leading-[var(--kit-leading-label)] ${failed.value && !running.value ? "text-[var(--kit-danger)]" : ""}`,
										},
										[
											running.value ? h("span", { class: "kit-shimmer-text" }, label) : label,
											running.value ? h(ProcessDots) : null,
										],
									),
									sources
										? h(
												"span",
												{
													"data-source-summary": "",
													class:
														"min-w-0 truncate text-[length:var(--kit-text-caption)] font-medium text-[var(--kit-fg)] group-open/exec:hidden",
												},
												sources,
											)
										: null,
									elapsed.value
										? h(
												"span",
												{
													class: `shrink-0 text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] tabular-nums ${running.value ? "kit-shimmer-text" : ""}`,
												},
												elapsed.value,
											)
										: null,
								],
							),
					// 时间线对齐展开箭头的中线。
					h("div", { class: "my-1 ml-3 space-y-1 border-l border-[var(--kit-border)] pl-3" }, [
						brief && elapsed.value ? h("span", { class: compactDuration }, elapsed.value) : null,
						...steps.value.map((part, index) =>
							part.type === "reasoning"
								? h(ReasoningBlock, {
										key: reasoningKey(part, steps.value[index - 1]),
										text: part.text,
										status: part.status,
									})
								: h(ToolCallCard, {
										key: part.id ?? part.toolId,
										part,
										waitingLabel: brief ? waitLabel(part, strings, props.toolWaits) : undefined,
									}),
						),
					]),
				],
			);
		};
	},
});
