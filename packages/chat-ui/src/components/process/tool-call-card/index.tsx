import { memo, useContext } from "react";
import { HighlightTokens } from "../../code-highlighter/index.tsx";
import { format, resolveStrings, useKitLocale, useKitStrings } from "../../kit-i18n/index.ts";
import { ProcessStep, ProcessValue, ProcessValueCode, StepVisited } from "../step/index.tsx";
import { toolSummary } from "../tool-summary/index.ts";
import toolSummaryStrings from "../tool-summary/strings.ts";
import toolCallCardStrings, { type ToolCallCardStrings } from "./strings.ts";

export type ToolPart = Extract<import("@openagentkit/sdk/messages").MessagePart, { type: "tool" }>;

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

/** JSON 对象/数组判定：仅接受可完整解析的结构化输出，其余按原文文本展示。 */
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

// 快照重建会替换 part 与 JSON 对象。按实际展示文本复用，允许同一次调用继续补齐输出。
const ToolValue = memo(function ToolValue({ label, text }: { label: string; text: string }) {
	const visited = useContext(StepVisited);
	const json = isJsonPayload(text);
	return (
		<ProcessValue label={label} lang={json ? "json" : undefined}>
			{json ? (
				<pre className="font-mono text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg)] [overflow-wrap:anywhere] whitespace-pre-wrap">
					<code data-language="json">{visited ? <HighlightTokens language="json" text={text} /> : text}</code>
				</pre>
			) : (
				<ProcessValueCode text={text} />
			)}
		</ProcessValue>
	);
});

/** 工具调用时间线步骤：动词 + 操作对象预览；输入按设计稿带语言行（仅结构化 JSON 时显示）；输出按内容类型渲染。 */
export function ToolCallCard({
	part,
	waitingLabel,
	className,
	contentMaxHeight,
	strings: stringsOverride,
}: {
	part: ToolPart;
	waitingLabel?: string;
	/** 追加到卡片根节点（details）的工具类。 */
	className?: string;
	/** 展开内容区限高，透传 ProcessStep；不传用默认 max-h-80。 */
	contentMaxHeight?: string;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<ToolCallCardStrings>;
}) {
	const strings = resolveStrings(toolCallCardStrings, useKitLocale(), stringsOverride);
	const summaryStrings = useKitStrings(toolSummaryStrings);
	const clarification = part.name === "kit_ask_user" && !part.toolSource;
	const state = part.status === "running" ? "running" : part.status === "error" ? "failed" : "done";
	const ariaLabel = format(strings.aria, { name: part.name });
	if (clarification) {
		return (
			<ProcessStep
				ariaLabel={ariaLabel}
				verb={strings.clarification}
				status={part.status === "running" ? strings.waitingForAnswer : strings.status[part.status]}
				state={state}
				className={className}
			/>
		);
	}
	const { verb, badge } = toolSummary(part, summaryStrings);
	const source = part.toolSource ? { kind: part.toolSource, label: summaryStrings.source[part.toolSource] } : undefined;
	return (
		<ProcessStep
			ariaLabel={ariaLabel}
			verb={verb}
			source={source}
			preview={badge}
			status={waitingLabel ?? strings.status[part.status]}
			state={waitingLabel ? "idle" : state}
			className={className}
			contentMaxHeight={contentMaxHeight}
		>
			<div className="space-y-2">
				{part.input !== undefined ? (
					<ToolValue label={strings.inputParams} text={displayValue(part.input, strings.serializeFallback)} />
				) : null}
				{part.output !== undefined ? (
					<ToolValue label={strings.result} text={displayValue(part.output, strings.serializeFallback)} />
				) : null}
			</div>
			{part.input === undefined && part.output === undefined ? (
				<p className="text-[var(--kit-fg-muted)]">{strings.noDetail}</p>
			) : null}
		</ProcessStep>
	);
}
