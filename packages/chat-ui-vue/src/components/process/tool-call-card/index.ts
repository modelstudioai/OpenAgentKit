import type { MessagePart } from "@openagentkit/sdk/messages";
import { computed, defineComponent, h, inject } from "vue";
import { HighlightTokens } from "../../code-highlighter/index.ts";
import { format, resolveStrings, useKitLocale } from "../../kit-i18n/index.ts";
import { ProcessStep, ProcessValue, ProcessValueCode, StepVisited } from "../step/index.ts";
import { toolSummary, toolSummaryStrings } from "../tool-summary/index.ts";
import toolCallCardStrings, { type ToolCallCardStrings } from "./strings.ts";

export { type ToolCallCardStrings, toolCallCardStrings };

export type ToolPart = Extract<MessagePart, { type: "tool" }>;

/** 对象和可完整解析的 JSON 文本都按两空格缩进展示；其余文本原样返回。 */
function displayValue(value: unknown, fallback: string): string {
	try {
		if (typeof value !== "string") return JSON.stringify(value, null, 2) ?? String(value);
		if (!isJsonPayload(value)) return value;
		return JSON.stringify(JSON.parse(value), null, 2);
	} catch {
		return fallback;
	}
}

function isJsonPayload(text: string): boolean {
	const trimmed = text.trim();
	if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return false;
	try {
		void JSON.parse(trimmed);
		return true;
	} catch {
		return false;
	}
}

/** 按展示文本复用同一调用的内容。折叠时保留完整原文，第一次查看时才高亮。 */
const ToolValue = defineComponent({
	name: "ToolValue",
	props: {
		label: { type: String, required: true },
		text: { type: String, required: true },
	},
	setup(props) {
		const visited = inject(StepVisited);
		const json = computed(() => isJsonPayload(props.text));
		return () =>
			h(ProcessValue, { label: props.label, lang: json.value ? "json" : undefined }, () => {
				if (!json.value) return h(ProcessValueCode, { text: props.text });
				return h(
					"pre",
					{
						class:
							"font-mono text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg)] [overflow-wrap:anywhere] whitespace-pre-wrap",
					},
					[
						h(
							"code",
							{ "data-language": "json" },
							visited?.value ? [h(HighlightTokens, { language: "json", text: props.text })] : props.text,
						),
					],
				);
			});
	},
});

function renderToolDetails(part: ToolPart, strings: ToolCallCardStrings) {
	return h("div", { class: "space-y-2" }, [
		part.input !== undefined
			? h(ToolValue, { label: strings.inputParams, text: displayValue(part.input, strings.serializeFallback) })
			: null,
		part.output !== undefined
			? h(ToolValue, { label: strings.result, text: displayValue(part.output, strings.serializeFallback) })
			: null,
		part.input === undefined && part.output === undefined
			? h("p", { class: "text-[var(--kit-fg-muted)]" }, strings.noDetail)
			: null,
	]);
}

export const ToolCallCard = defineComponent({
	name: "ToolCallCard",
	props: {
		part: { type: Object as () => ToolPart, required: true },
		waitingLabel: { type: String, default: undefined },
		className: { type: String, default: undefined },
		contentMaxHeight: { type: String, default: undefined },
		strings: { type: Object as () => Partial<ToolCallCardStrings>, default: undefined },
	},
	setup(props) {
		return () => {
			const locale = useKitLocale();
			const strings = resolveStrings(toolCallCardStrings, locale, props.strings);
			const { name, status } = props.part;
			const ariaLabel = format(strings.aria, { name });
			const state = status === "error" ? "failed" : status;
			if (name === "kit_ask_user" && !props.part.toolSource) {
				return h(ProcessStep, {
					ariaLabel,
					verb: strings.clarification,
					status: status === "running" ? strings.waitingForAnswer : strings.status[status],
					state,
					className: props.className,
				});
			}
			const { verb, badge } = toolSummary(props.part, toolSummaryStrings[locale]);
			const kind = props.part.toolSource;
			return h(
				ProcessStep,
				{
					ariaLabel,
					verb,
					preview: badge,
					source: kind ? { kind, label: toolSummaryStrings[locale].source[kind] } : undefined,
					status: props.waitingLabel ?? strings.status[status],
					state: props.waitingLabel ? "idle" : state,
					className: props.className,
					contentMaxHeight: props.contentMaxHeight,
				},
				{ default: () => renderToolDetails(props.part, strings) },
			);
		};
	},
});
