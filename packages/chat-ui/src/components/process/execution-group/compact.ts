import type { MessagePart } from "@openagentkit/sdk/messages";
import type { ExecutionGroupStrings } from "./strings.ts";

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

function activeLabel(active: Step[], strings: Required<ExecutionGroupStrings>, pendingApprovalIds?: readonly string[]) {
	if (active.some((part) => part.type === "tool" && part.name === "kit_ask_user")) return strings.answer;
	if (active.some((part) => part.type === "tool" && pendingApprovalIds?.includes(part.toolId))) return strings.confirm;
	return active.length === 1 ? activity(active[0]!, strings) : strings.processing;
}

/** 仅汇总当前执行组。步骤之间的短暂空档继续显示进度，失败和中断不被成功步骤覆盖。 */
export function compactSummary(
	parts: Step[],
	strings: Required<ExecutionGroupStrings>,
	streamingTail: boolean,
	pendingApprovalIds?: readonly string[],
) {
	const active = parts.filter((part) => part.status === "running" || part.status === "streaming");
	const failures = parts.filter((part) => part.status === "error" || part.status === "failed").length;
	const interrupted = parts.some((part) => part.status === "interrupted");
	const issue = failures
		? strings.failureCount.replace("{{count}}", String(failures))
		: interrupted
			? strings.stopped
			: "";
	const progress = active.length || (streamingTail && !issue) ? activeLabel(active, strings, pendingApprovalIds) : "";
	const fallback = parts.some((part) => part.type === "tool") ? strings.viewProcess : strings.viewThinking;
	return { label: [progress, issue].filter(Boolean).join(" · ") || fallback, failed: failures > 0 };
}
