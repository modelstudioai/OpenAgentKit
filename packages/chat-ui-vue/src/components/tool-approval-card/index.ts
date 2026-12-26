import type { ChatToolApproval } from "@openagentkit/sdk/chat";
import { parseToolArguments, type ToolApprovalDecision } from "@openagentkit/sdk/protocol";
import { computed, defineComponent, h, type PropType, ref, watch } from "vue";
import { ToolIcon } from "../icons/index.ts";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import toolApprovalCardStrings, { type ToolApprovalCardStrings } from "./strings.ts";

export { type ToolApprovalCardStrings, toolApprovalCardStrings };

function serialize(value: unknown, strings: ToolApprovalCardStrings): string {
	try {
		return JSON.stringify(value, null, 2) ?? strings.noParams;
	} catch {
		return strings.paramError;
	}
}

function paramSummary(args: unknown): string | undefined {
	const truncate = (text: string) => {
		const compact = text.replace(/\s+/g, " ").trim();
		return compact.length > 40 ? `${compact.slice(0, 40)}…` : compact;
	};
	if (!args || typeof args !== "object" || Array.isArray(args))
		return typeof args === "string" && args.trim() ? truncate(args) : undefined;
	for (const [key, value] of Object.entries(args)) {
		if (typeof value === "string" && value.trim()) return `${key}: ${truncate(value)}`;
	}
	return undefined;
}

function writePreview(approval: ChatToolApproval, strings: ToolApprovalCardStrings) {
	const args = parseToolArguments(approval.arguments);
	const path = typeof args?.file_path === "string" && args.file_path.trim() ? args.file_path : strings.pathUnknown;
	const target = approval.write_target;
	return h("div", { class: "grid min-w-0 gap-1" }, [
		h("p", { class: "font-medium" }, strings.cloudWrite),
		h("code", { dir: "ltr", class: "whitespace-pre-wrap" }, path),
		target ? h("p", { class: "text-[var(--kit-fg-muted)]" }, [strings.guard[target.location], " ", target.path]) : null,
		h(
			"pre",
			{
				tabindex: 0,
				class:
					"max-h-[min(25dvh,12lh)] min-w-0 overflow-auto overscroll-contain rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] p-3 font-mono text-[length:var(--kit-text-caption)] whitespace-pre-wrap [overflow-wrap:anywhere]",
			},
			approval.name === "write" && typeof args?.content === "string"
				? args.content
				: serialize(args ?? approval.arguments, strings),
		),
	]);
}

/** HITL 审批卡：允许与拒绝都一步直提；结果不明或过期时提供刷新入口。 */
export const ToolApprovalCard = defineComponent({
	name: "ToolApprovalCard",
	props: {
		approval: { type: Object as () => ChatToolApproval, required: true },
		onDecision: { type: Function as PropType<(decision: ToolApprovalDecision) => Promise<void>>, required: true },
		onDenyAndDraft: { type: Function as PropType<(approval: ChatToolApproval) => Promise<void>>, default: undefined },
		onRefresh: { type: Function as PropType<() => Promise<void>>, required: true },
		onStop: { type: Function as PropType<() => void>, default: undefined },
		strings: { type: Object as () => Partial<ToolApprovalCardStrings>, default: undefined },
	},
	setup(props) {
		const strings = computed(() => resolveStrings(toolApprovalCardStrings, useKitLocale(), props.strings));
		const parameters = computed(() => serialize(props.approval.arguments, strings.value));
		const summary = computed(() => paramSummary(props.approval.arguments));
		const requestKey = computed(() => {
			const { batch_id, call_id, request_event_id } = props.approval;
			return JSON.stringify([batch_id, call_id, request_event_id]);
		});
		type Action = "allow" | "deny" | "refresh" | "draft";
		const progress = ref<{ busy?: Action; error?: "submitFailed" | "refreshFailed" }>({});
		// 单卡也可独立复用；旧请求的异步结果只写入它自己的状态。
		watch(requestKey, () => {
			progress.value = {};
		});
		const perform = (action: Action) => {
			if (action === "refresh") return props.onRefresh();
			if (action === "draft") return props.onDenyAndDraft?.(props.approval);
			const { batch_id, call_id } = props.approval;
			return props.onDecision({ batch_id, call_id, result: action });
		};
		const run = async (action: Action) => {
			const state = progress.value;
			const { status, actionable } = props.approval;
			if (action === "allow" && props.approval.write_blocked) return;
			if (state.busy || (action !== "refresh" && (status !== "pending" || !actionable || state.error))) return;
			state.busy = action;
			try {
				await perform(action);
				state.error = undefined;
			} catch {
				state.error = action === "refresh" ? "refreshFailed" : "submitFailed";
			} finally {
				state.busy = undefined;
			}
		};
		// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 审批卡按头部、参数、动作结构平铺，与 React 版保持同一阅读顺序
		return () => {
			const approval = props.approval;
			const { busy, error } = progress.value;
			const name = approval.name || strings.value.unknownTool;
			const cloudWrite = approval.tool_type === "builtin" && (approval.name === "write" || approval.name === "edit");
			const origin = [
				approval.server_label?.trim(),
				approval.session_thread_id !== "thrd_main" && approval.session_thread_id,
			]
				.filter(Boolean)
				.join(" · ");
			const pending = approval.status === "pending";
			const actionable = approval.actionable && pending && !error;
			const incomplete = !approval.actionable && pending;
			const recoverable = pending || approval.status === "uncertain" || approval.status === "stale";
			const actions = actionable
				? h("div", { class: "kit-approval-actions" }, [
						h(
							"button",
							{ type: "button", disabled: !!busy, onClick: () => void run("deny") },
							busy === "deny" ? strings.value.submitting : strings.value.deny,
						),
						cloudWrite && !approval.write_block_reason && props.onDenyAndDraft
							? h(
									"button",
									{ type: "button", disabled: !!busy, onClick: () => void run("draft") },
									busy === "draft" ? strings.value.submitting : strings.value.denyAndDraft,
								)
							: null,
						h(
							"button",
							{
								type: "button",
								class: "kit-approval-primary",
								disabled: !!busy || approval.write_blocked,
								onClick: () => void run("allow"),
							},
							busy === "allow" ? strings.value.submitting : strings.value.allow,
						),
					])
				: recoverable
					? h("div", { class: "kit-approval-actions" }, [
							incomplete && props.onStop
								? h("button", { type: "button", onClick: () => props.onStop?.() }, strings.value.stop)
								: null,
							h(
								"button",
								{ type: "button", disabled: !!busy, onClick: () => void run("refresh") },
								busy === "refresh" ? strings.value.refreshing : strings.value.refresh,
							),
						])
					: null;
			return h(
				"section",
				{
					key: requestKey.value,
					"aria-label": format(strings.value.aria, { name }),
					class:
						"grid min-w-0 gap-3 rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-3 text-[length:var(--kit-text-label)] leading-[var(--kit-leading-label)] [overflow-wrap:anywhere] motion-safe:animate-[var(--kit-animate-in)] sm:p-4",
				},
				[
					h("div", { class: "flex min-w-0 items-start gap-2" }, [
						h(ToolIcon, { size: 16, class: "mt-1 shrink-0 text-[var(--kit-warning-fg)]" }),
						h("div", { class: "min-w-0 flex-1" }, [
							h("p", { class: "font-semibold text-[var(--kit-fg)]" }, format(strings.value.request, { name })),
							h(
								"p",
								{
									class:
										"text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]",
								},
								[h("span", approval.tool_type || strings.value.unknownType), origin ? ` · ${origin}` : null],
							),
							!pending || (actionable && !busy)
								? h(
										"span",
										{ role: "status", class: pending ? "sr-only" : "block text-[var(--kit-fg-muted)]" },
										strings.value.status[approval.status],
									)
								: null,
						]),
					]),
					approval.write_blocked
						? h(
								"p",
								{ role: "alert", class: "text-[var(--kit-danger)]" },
								strings.value[approval.write_block_reason ?? "blocked"],
							)
						: null,
					cloudWrite ? writePreview(approval, strings.value) : null,
					h(
						"details",
						{ class: "kit-collapse group min-w-0 rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)]" },
						[
							h(
								"summary",
								{
									class:
										"flex cursor-pointer list-none items-center gap-2 px-3 py-2 select-none [&::-webkit-details-marker]:hidden",
								},
								[
									!cloudWrite && summary.value
										? h(
												"span",
												{
													class:
														"min-w-0 flex-1 truncate font-mono text-[length:var(--kit-text-caption)] text-[var(--kit-fg)]",
												},
												summary.value,
											)
										: null,
									h(
										"span",
										{
											class:
												"flex min-w-0 items-center gap-1 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] transition-colors group-hover:text-[var(--kit-fg)]",
										},
										[
											strings.value.viewParams,
											h(
												"svg",
												{
													viewBox: "0 0 24 24",
													fill: "none",
													stroke: "currentColor",
													"stroke-width": "1.5",
													"aria-hidden": "true",
													class:
														"size-3.5 shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none",
												},
												[h("path", { "stroke-linecap": "round", "stroke-linejoin": "round", d: "m9 6 6 6-6 6" })],
											),
										],
									),
								],
							),
							h(
								"pre",
								{
									tabindex: 0,
									class:
										"group-open:motion-safe:animate-[var(--kit-animate-expand)] max-h-[min(25dvh,12lh)] sm:max-h-[min(35dvh,15lh)] overflow-auto overscroll-contain border-t border-[var(--kit-border)] px-3 py-2 leading-[var(--kit-leading-caption)] whitespace-pre-wrap font-mono text-[length:var(--kit-text-caption)] [overflow-wrap:anywhere]",
								},
								parameters.value,
							),
						],
					),
					incomplete ? h("p", { class: "text-[var(--kit-fg-muted)]" }, strings.value.notActionable) : null,
					actions,
					error && (pending || error === "refreshFailed")
						? h("p", { role: "alert", class: "text-[var(--kit-danger)]" }, strings.value[error])
						: null,
				],
			);
		};
	},
});
