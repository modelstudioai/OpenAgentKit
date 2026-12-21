import { computed, defineComponent, h } from "vue";
import { resolveStrings, useKitLocale } from "../../kit-i18n/index.ts";
import { ProcessStep } from "../step/index.ts";
import reasoningBlockStrings, { type ReasoningBlockStrings } from "./strings.ts";

export { type ReasoningBlockStrings, reasoningBlockStrings };

export const ReasoningBlock = defineComponent({
	name: "ReasoningBlock",
	props: {
		text: { type: String, required: true },
		status: { type: String as () => "streaming" | "done" | "failed" | "interrupted", default: undefined },
		className: { type: String, default: undefined },
		contentMaxHeight: { type: String, default: undefined },
		strings: { type: Object as () => Partial<ReasoningBlockStrings>, default: undefined },
	},
	setup(props) {
		const strings = computed(() => resolveStrings(reasoningBlockStrings, useKitLocale(), props.strings));
		const preview = computed(() =>
			props.text
				.split("\n")
				.map((line) => line.trim())
				.find(Boolean),
		);
		const state = computed(() =>
			props.status === "streaming" ? "running" : props.status === "failed" ? "failed" : props.status ? "done" : "idle",
		);
		const verb = computed(() =>
			props.status === "failed"
				? strings.value.failed
				: props.status === "interrupted"
					? strings.value.interrupted
					: strings.value.label,
		);
		return () =>
			h(
				ProcessStep,
				{
					ariaLabel: strings.value.aria,
					verb: verb.value,
					preview: preview.value,
					state: state.value,
					className: props.className,
					contentMaxHeight: props.contentMaxHeight,
				},
				{
					default: () =>
						// 设计稿 312:14842：思考详情收进 tint 块（与工具参数/结果块同语言）。
						h(
							"div",
							{
								class:
									"rounded-[var(--kit-radius-panel)] bg-[var(--kit-bg-subtle)] px-6 py-3 text-[var(--kit-fg-muted)] leading-[var(--kit-leading-body)] [overflow-wrap:anywhere] whitespace-pre-wrap",
							},
							props.text,
						),
				},
			);
	},
});
