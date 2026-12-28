import type { MessagePart } from "@openagentkit/sdk/messages";
import type { ToolSummaryStrings } from "../tool-summary/strings.ts";
import type { ExecutionGroupStrings } from "./strings.ts";

export type ToolWaits = ReadonlyMap<
	string,
	"confirm" | "connect" | "resend" | "paused" | "checking" | "unknown" | "receipt" | "verify"
>;

type Step = Extract<MessagePart, { type: "reasoning" | "tool" }>;

export const compactTrigger =
	"flex w-fit max-w-full cursor-pointer list-none items-center gap-1.5 rounded-[var(--kit-radius-sm)] py-1 text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] [&::-webkit-details-marker]:hidden";
export const compactArrow =
	"order-last size-3.5 shrink-0 transition-transform duration-[var(--kit-duration-fast)] group-open/exec:rotate-90 motion-reduce:transition-none";
export const compactDuration = "text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] tabular-nums";

// 旧数据可能没有分片 ID。相邻思考已合并，沿用前一工具身份，流式追加正文不改变键。
export function reasoningKey(part: Extract<Step, { type: "reasoning" }>, previous?: Step) {
	if (part.id) return part.id;
	const after = previous?.type === "tool" ? (previous.id ?? previous.toolId) : "start";
	return `reasoning:${after}:${part.startedAt ?? ""}`;
}

// 有些快照只在回合结束时给思考补终态。后续已有工具或正文时，不再将旧思考当作当前进度。
// 仅调整展示，不改 SDK 分片，失败、中断和仍在运行的并发工具均保留。
export function compactSteps(parts: Step[], ended: boolean): Step[] {
	const tail = ended ? undefined : parts.at(-1);
	return parts.map((part) =>
		part.type === "reasoning" && part.status === "streaming" && part !== tail ? { ...part, status: undefined } : part,
	);
}

// 只映射已知动作，不将工具名、参数或思考正文拼入折叠摘要。
function activity(step: Step, strings: Required<ExecutionGroupStrings>) {
	if (step.type === "reasoning") return strings.thinking;
	switch (step.name) {
		case "read":
		case "read_file":
		case "kit_local_read":
			return strings.reading;
		case "write":
		case "write_file":
		case "kit_local_write":
		case "kit_local_edit":
		case "edit":
			return strings.writing;
		case "web_search":
		case "grep":
		case "glob":
		case "kit_local_grep":
		case "kit_local_glob":
			return strings.searching;
		case "bash":
		case "shell":
		case "execute_command":
		case "kit_local_shell":
			return strings.command;
		default:
			return strings.processing;
	}
}

// 单步和整组共享同一优先级。工具结果已到达时不再显示等待提示。
const waitPriority = [
	"unknown",
	"receipt",
	"uncertain",
	"verify",
	"answer",
	"confirm",
	"denied",
	"stale",
	"paused",
	"resend",
	"connect",
	"submitting",
	"submitted",
	"checking",
] as const;

function waitReason(step: Step, waits?: ToolWaits) {
	if (step.type !== "tool" || step.status !== "running") return;
	if (step.name === "kit_ask_user" && !step.toolSource) return "answer";
	if (step.toolSource === "cloud" && step.approvalStatus)
		return step.approvalStatus === "pending" ? "confirm" : step.approvalStatus;
	return step.id ? waits?.get(step.id) : undefined;
}

export function waitLabel(step: Step, strings: Required<ExecutionGroupStrings>, waits?: ToolWaits) {
	const reason = waitReason(step, waits);
	return reason && strings[reason];
}

function activeLabel(active: Step[], strings: Required<ExecutionGroupStrings>, waits?: ToolWaits) {
	const reasons = active.map((step) => waitReason(step, waits));
	for (const key of waitPriority) {
		if (reasons.includes(key)) return strings[key];
	}
	return active.length === 1 ? activity(active[0]!, strings) : strings.processing;
}

// 同一组有两个来源时，把等待状态标在所属来源旁，避免将本机审批误读为云端审批。
function mixedWaitLabel(
	parts: Step[],
	strings: Required<ExecutionGroupStrings>,
	waits?: ToolWaits,
	sources?: ToolSummaryStrings["source"],
) {
	if (!sources || parts.some((part) => waitReason(part, waits) === "answer")) return;
	const groups = new Map<"local" | "cloud", Step[]>();
	for (const part of parts) {
		if (part.type !== "tool" || !part.toolSource) continue;
		const group = groups.get(part.toolSource) ?? [];
		if (waitReason(part, waits)) group.push(part);
		groups.set(part.toolSource, group);
	}
	if (groups.size < 2 || !Array.from(groups.values()).some((group) => group.length)) return;
	return Array.from(groups, ([source, pending]) =>
		pending.length ? `${sources[source]} (${activeLabel(pending, strings, waits)})` : sources[source],
	).join(" · ");
}

/** 仅汇总当前执行组。步骤之间的短暂空档继续显示进度，失败和中断不被成功步骤覆盖。 */
export function compactSummary(
	parts: Step[],
	strings: Required<ExecutionGroupStrings>,
	streamingTail: boolean,
	toolWaits?: ToolWaits,
	sources?: ToolSummaryStrings["source"],
) {
	const active = parts.filter((part) => part.status === "running" || part.status === "streaming");
	const failures = parts.filter((part) => part.status === "error" || part.status === "failed").length;
	const interrupted = parts.some((part) => part.status === "interrupted");
	const issue = failures
		? strings.failureCount.replace("{{count}}", String(failures))
		: interrupted
			? strings.stopped
			: "";
	const mixed = mixedWaitLabel(parts, strings, toolWaits, sources);
	const progress =
		mixed ?? (active.length || (streamingTail && !interrupted) ? activeLabel(active, strings, toolWaits) : "");
	const fallback = parts.some((part) => part.type === "tool") ? strings.viewProcess : strings.viewThinking;
	return {
		label: [progress, issue].filter(Boolean).join(" · ") || fallback,
		failed: failures > 0,
		includesSources: !!mixed,
	};
}
