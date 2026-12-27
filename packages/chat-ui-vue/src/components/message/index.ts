import type { ChatMultiAgent } from "@openagentkit/sdk/chat";
import type { ChatMessage, MessagePart } from "@openagentkit/sdk/messages";
import {
	clarificationFunctionName,
	mcpInputMarkerRanges,
	parseSkillDirective,
	readClarificationReply,
} from "@openagentkit/sdk/protocol";
import { computed, defineComponent, Fragment, h, type PropType, type Slot, type VNode } from "vue";
import { Actions, ActionsCopy } from "../actions/index.ts";
import { ArtifactCard } from "../artifact-card/index.ts";
import { AttachmentFileCard } from "../attachments/index.ts";
import { CircleXIcon, InfoIcon } from "../icons/index.ts";
import { resolveStrings, useKitLocale, withIdentifierBreaks } from "../kit-i18n/index.ts";
import { Markdown } from "../markdown/index.ts";
import type { ToolWaits } from "../process/execution-group/compact.ts";
import { ExecutionGroup, isProcessPart, type ProcessPart } from "../process/execution-group/index.ts";
import { isThreadRunning, SubAgentCard } from "../process/sub-agent-card/index.ts";
import { ProcessingIndicator } from "../processing-indicator/index.ts";
import { McpGlyph, SkillGlyph } from "../sender/index.ts";
import messageStrings, { type MessageStrings } from "./strings.ts";

export { type MessageStrings, messageStrings };

function displayValue(value: unknown, fallback: string): string {
	if (typeof value === "string") return value;
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		return fallback;
	}
}

function copyableText(message: ChatMessage): string {
	return message.parts
		.filter((part): part is Extract<MessagePart, { type: "text" }> => part.type === "text")
		.map((part) => part.text)
		.join("");
}

/** 用户气泡正文分段：技能按协议 token、MCP 按 `@name` 输入标记（无协议 token 形态，ADR-0016），
 * 依原文位置穿插交错。 */
type UserTextSegment =
	| { kind: "text"; value: string }
	| { kind: "skill"; name: string }
	| { kind: "mcp"; name: string };

/** 先按位置切出 MCP 输入标记，各间隙文本再按已知技能名解析协议 token；未知名标记与手打的
 * 未知 `/foo` 都按原文保留，两份名单都缺时返回 null（整段纯文本）。 */
function parseUserTextSegments(
	text: string,
	skills: string[] | undefined,
	mcpServers: string[] | undefined,
): UserTextSegment[] | null {
	const skillNames = skills ?? [];
	const mcpNames = mcpServers ?? [];
	if (skillNames.length === 0 && mcpNames.length === 0) return null;
	const segments: UserTextSegment[] = [];
	let cursor = 0;
	for (const marker of mcpInputMarkerRanges(text, mcpNames)) {
		if (marker.start > cursor) segments.push(...parseSkillDirective(text.slice(cursor, marker.start), skillNames));
		segments.push({ kind: "mcp", name: marker.name });
		cursor = marker.end;
	}
	if (cursor < text.length) segments.push(...parseSkillDirective(text.slice(cursor), skillNames));
	return segments;
}

/** 用户气泡正文：按已知技能名解析协议 token、已知 MCP 名解析 `@name` 输入标记，在原位
 *  穿插还原对应 chip（ADR-0016）；未知名 token 与手打的未知 `/foo`、`@bar` 按原文显示，
 *  名单缺失时整段纯文本。键位按内容+出现序，不用数组序。 */
function renderUserText(text: string, skills: string[] | undefined, mcpServers: string[] | undefined): VNode {
	const segments = parseUserTextSegments(text, skills, mcpServers);
	if (!segments || segments.every((segment) => segment.kind === "text")) {
		return h("div", { class: "whitespace-pre-wrap" }, withIdentifierBreaks(text));
	}
	const counters = new Map<string, number>();
	const nodes: VNode[] = [];
	for (const segment of segments) {
		const base = segment.kind === "text" ? `text:${segment.value}` : `${segment.kind}:${segment.name}`;
		const occurrence = counters.get(base) ?? 0;
		counters.set(base, occurrence + 1);
		nodes.push(
			segment.kind === "text"
				? h("span", { key: `${base}#${occurrence}` }, withIdentifierBreaks(segment.value))
				: h(
						"span",
						{
							key: `${base}#${occurrence}`,
							class:
								"inline-flex items-center gap-1 rounded-[var(--kit-radius-chip)] bg-[var(--kit-skill-chip-bg)] px-2 py-0.5 align-baseline text-[length:var(--kit-text-label)] font-medium text-[var(--kit-skill-chip-fg)]",
						},
						[
							h(segment.kind === "skill" ? SkillGlyph : McpGlyph, { className: "size-3.5 shrink-0" }),
							h("span", { class: "min-w-0" }, withIdentifierBreaks(segment.name)),
						],
					),
		);
	}
	return h("div", { class: "whitespace-pre-wrap" }, nodes);
}

function formatMessageTime(date: Date): string {
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 触屏上常显，鼠标悬停与键盘聚焦时显示。 */
const HOVER_REVEAL =
	"opacity-0 transition-opacity duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] group-hover/message:opacity-100 group-focus-within/message:opacity-100 [@media(hover:none)]:opacity-100 motion-reduce:transition-none";

/** 工作区上传件独立成行，只展示文件，不提供产物下载或输入框移除操作。 */
function renderUserAttachments(parts: Extract<MessagePart, { type: "attachment" }>[], slot?: Slot) {
	if (!parts.length) return null;
	return h(
		"div",
		{
			class:
				"ml-auto flex min-w-0 max-w-[85%] flex-wrap animate-[var(--kit-animate-overlay-in)] justify-end gap-1.5 sm:max-w-[75%]",
		},
		parts.map((part) => {
			const key = part.id ?? part.file.file_id;
			if (slot) return h(Fragment, { key }, slot({ part }));
			return h(AttachmentFileCard, {
				key,
				item: { uid: part.file.file_id, name: part.file.filename ?? part.file.file_id },
				className: "w-56 min-w-0! max-w-full!",
			});
		}),
	);
}

function renderStatus(
	status: ChatMessage["status"],
	role: ChatMessage["role"],
	strings: MessageStrings,
	workspace: boolean,
): VNode | null {
	// 用户的乐观消息只显示正文，发送进度由列表尾部统一提示。
	if (status !== "failed" && status !== "interrupted") return null;
	const label = role === "user" ? strings.sendFailed : strings.generationFailed;
	if (workspace) {
		const failed = status === "failed";
		return h(
			"div",
			{
				role: "status",
				class: `flex min-w-0 items-center ${role === "user" ? "justify-end gap-1" : "gap-2"} text-[length:var(--kit-text-label)] leading-[var(--kit-leading-label)] [overflow-wrap:anywhere] ${failed ? "text-[var(--kit-danger)]" : "text-[var(--kit-fg-muted)]"}`,
			},
			[
				h("span", { class: role === "user" ? "shrink-0" : "flex w-6 shrink-0 justify-center" }, [
					h(failed ? CircleXIcon : InfoIcon, { size: 16 }),
				]),
				failed ? label : strings.interrupted,
			],
		);
	}
	if (status === "failed")
		return h("span", { class: "text-[length:var(--kit-text-caption)] text-[var(--kit-danger)]" }, label);
	return h("span", { class: "text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]" }, strings.interrupted);
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 分片渲染按协议类型平铺，与 React 版保持同一顺序
function renderPart(
	part: MessagePart,
	role: ChatMessage["role"],
	skills: string[] | undefined,
	mcpServers: string[] | undefined,
	strings: MessageStrings,
	slots: Record<string, ((props: Record<string, unknown>) => VNode[]) | undefined>,
	multiAgent?: ChatMultiAgent,
	onArtifactOpen?: (fileId: string, contentType?: string) => void,
	onArtifactDownload?: (fileId: string) => void,
): VNode[] {
	if (part.type === "text")
		return [
			role === "user" ? renderUserText(part.text, skills, mcpServers) : h(Markdown, { key: part.id }, () => part.text),
		];
	if (part.type === "sub-agent") {
		const slot = slots["sub-agent"];
		if (slot) return slot({ part });
		if (!multiAgent) return [];
		return [
			h(SubAgentCard, {
				threadId: part.threadId,
				multiAgent,
				onArtifactOpen,
				onArtifactDownload,
			}),
		];
	}
	if (part.type === "artifact") {
		const slot = slots.artifact;
		if (slot) return slot({ part });
		return [
			h(ArtifactCard, {
				className: "w-80!",
				filename: part.artifact.filename ?? part.artifact.file_id,
				contentType: part.artifact.content_type,
				onOpen: onArtifactOpen ? () => onArtifactOpen(part.artifact.file_id, part.artifact.content_type) : undefined,
				onDownload: onArtifactDownload ? () => onArtifactDownload(part.artifact.file_id) : undefined,
			}),
		];
	}
	if (part.type === "attachment") {
		const slot = slots.attachment;
		if (slot) return slot({ part });
		const label = part.file.filename ?? part.file.file_id;
		return [
			h(
				"div",
				{
					class:
						"my-1.5 inline-flex max-w-full items-center rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] px-2 py-1 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]",
				},
				label,
			),
		];
	}
	if (part.type === "unknown")
		return [
			h("details", { class: "my-2 text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]" }, [
				h("summary", { class: "cursor-pointer" }, [strings.unrecognizedPrefix, part.label]),
				h(
					"pre",
					{ class: "mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]" },
					displayValue(part.value, strings.serializeFallback),
				),
			]),
		];
	if (part.type === "status")
		return [h("div", { class: "my-1 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]" }, part.text)];
	return [];
}

function surfaceClass(variant: "default" | "workspace", role: ChatMessage["role"]): string {
	if (variant === "workspace") {
		return role === "user"
			? "max-w-[min(456px,90%)] rounded-[var(--kit-radius-composer)_var(--kit-radius-chip)_var(--kit-radius-composer)_var(--kit-radius-composer)] bg-[var(--kit-user-bubble)] px-4 py-2.5 text-[var(--kit-user-bubble-fg)]"
			: "w-full";
	}
	return `max-w-[78ch] rounded-[var(--kit-radius)] border border-[var(--kit-border)] px-4 py-3 ${
		role === "user" ? "bg-[var(--kit-user-bubble)]" : "bg-[var(--kit-assistant-bubble)]"
	}`;
}

type RenderItem = { kind: "part"; part: MessagePart } | { kind: "run"; parts: ProcessPart[]; ended: boolean };

/** 只拼接相邻的同类增量。保留首片身份和思考末片状态，不改写 SDK 快照。 */
function mergeAdjacentParts(source: MessagePart[]) {
	const parts: MessagePart[] = [];
	for (const part of source) {
		const previous = parts.at(-1);
		if (part.type === "text" && previous?.type === "text") previous.text += part.text;
		else if (part.type === "reasoning" && previous?.type === "reasoning") {
			previous.text += part.text;
			previous.status = part.status;
		} else parts.push({ ...part });
	}
	return parts;
}

/** 连续的思考/工具分片折成一个执行容器；正文与其他分片打断分组。 */
function groupProcessRuns(parts: MessagePart[]): RenderItem[] {
	const items: RenderItem[] = [];
	let run: Extract<RenderItem, { kind: "run" }> | null = null;
	for (const part of parts) {
		if (isProcessPart(part)) {
			if (!run) {
				run = { kind: "run", parts: [], ended: false };
				items.push(run);
			}
			run.parts.push(part);
		} else {
			if (run) run.ended = true;
			run = null;
			items.push({ kind: "part", part });
		}
	}
	return items;
}

function clarificationReply(part: ProcessPart, strings: MessageStrings): VNode | null {
	if (part.type !== "tool" || part.name !== clarificationFunctionName || part.status !== "done") return null;
	const reply = readClarificationReply(part.input, part.output);
	if (!reply) return null;

	return h(
		"section",
		{
			key: `reply:${part.id ?? part.toolId}`,
			"aria-label": strings.clarificationAnswered,
			class: "my-2 min-w-0 border-s-2 border-[var(--kit-border)] ps-3 text-[length:var(--kit-text-label)]",
		},
		[
			h("p", { class: "font-medium text-[var(--kit-fg-muted)]" }, strings.clarificationAnswered),
			h("dl", { class: "mt-1 space-y-1" }, [
				...reply.rows.map((row) =>
					h("div", { key: row.id }, [
						h("dt", { class: "text-[var(--kit-fg-muted)]" }, row.prompt),
						h(
							"dd",
							{ class: "whitespace-pre-wrap [overflow-wrap:anywhere]" },
							row.values.join(strings.clarificationChoiceSeparator),
						),
					]),
				),
				reply.note
					? h("div", [
							h("dt", { class: "text-[var(--kit-fg-muted)]" }, strings.clarificationNote),
							h("dd", { class: "whitespace-pre-wrap [overflow-wrap:anywhere]" }, reply.note),
						])
					: null,
			]),
		],
	);
}

function renderActions(
	message: ChatMessage,
	text: string,
	strings: MessageStrings,
	onCopy: ((text: string) => void | Promise<void>) | undefined,
): VNode | null {
	if (message.role !== "assistant" || message.status !== "done" || !text.trim()) return null;
	return h(Actions, { ariaLabel: strings.actionsAriaLabel, className: "mt-1" }, () => [
		h(ActionsCopy, { text, onCopy }),
		message.createdAt
			? h(
					"time",
					{
						datetime: message.createdAt,
						class: `text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] ${HOVER_REVEAL}`,
					},
					formatMessageTime(new Date(message.createdAt)),
				)
			: null,
	]);
}

/** 用户消息悬停操作：复制原文与时间绝对定位在气泡下方，不占气泡高度。 */
function renderUserFooter(
	message: ChatMessage,
	text: string,
	strings: MessageStrings,
	onCopy: ((text: string) => void | Promise<void>) | undefined,
): VNode | null {
	if (message.role !== "user" || message.status !== "done" || !text.trim()) return null;
	return h(
		Actions,
		{
			ariaLabel: strings.actionsAriaLabel,
			className: `absolute top-full right-0 z-10 h-6 max-w-full flex-nowrap! [&_button]:h-6 [&_button]:py-0 [&>time]:truncate ${HOVER_REVEAL}`,
		},
		() => [
			h(ActionsCopy, { text, onCopy, iconOnly: true }),
			message.createdAt
				? h(
						"time",
						{
							datetime: message.createdAt,
							class: `text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] ${HOVER_REVEAL}`,
						},
						formatMessageTime(new Date(message.createdAt)),
					)
				: null,
		],
	);
}

/** 消息：文本 + Markdown；附件、产物、子 Agent 与执行过程通过同名插槽交给上层。 */
export const Message = defineComponent({
	name: "Message",
	props: {
		message: { type: Object as () => ChatMessage, required: true },
		variant: { type: String as () => "default" | "workspace", default: "default" },
		onCopy: { type: Function as PropType<(text: string) => void | Promise<void>>, default: undefined },
		skills: { type: Array as () => string[], default: undefined },
		/** 当前正文可识别的 MCP 服务名；用户气泡按 `@name` 输入标记原位穿插还原 MCP chip（ADR-0016）。 */
		mcpServers: { type: Array as () => string[], default: undefined },
		strings: { type: Object as () => Partial<MessageStrings>, default: undefined },
		processDisplay: { type: String as () => "detailed" | "compact", default: "detailed" },
		toolWaits: { type: Map as PropType<ToolWaits>, default: undefined },
		multiAgent: { type: Object, default: undefined },
		onArtifactDownload: { type: Function as PropType<(fileId: string) => void>, default: undefined },
		onArtifactOpen: {
			type: Function as PropType<(fileId: string, contentType?: string) => void>,
			default: undefined,
		},
	},
	setup(props, { slots }) {
		const strings = computed(() => resolveStrings(messageStrings, useKitLocale(), props.strings));
		// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 消息组合按 DOM 结构平铺，拆分反而割裂阅读顺序
		return () => {
			const message = props.message;
			const workspace = props.variant === "workspace";
			const workspaceUser = workspace && message.role === "user";
			const attachments = workspaceUser ? message.parts.filter((part) => part.type === "attachment") : [];
			const parts = mergeAdjacentParts(
				attachments.length ? message.parts.filter((part) => part.type !== "attachment") : message.parts,
			);
			const text = copyableText(message);
			const streaming = message.status === "streaming";
			const onlyPart = parts.length === 1 ? parts[0] : undefined;
			const inSummary =
				!slots.process &&
				message.role === "assistant" &&
				onlyPart?.type === "reasoning" &&
				onlyPart.status === message.status;
			const status = inSummary ? null : renderStatus(message.status, message.role, strings.value, workspace);
			const nodes: VNode[] = [];
			if (!workspaceUser && status) nodes.push(h("div", { class: "mb-2" }, [status]));
			for (const item of groupProcessRuns(parts)) {
				if (item.kind === "run") {
					if (slots.process) nodes.push(...slots.process({ parts: item.parts, ended: item.ended, streaming }));
					else
						nodes.push(
							h(ExecutionGroup, {
								key: item.parts[0]?.id,
								parts: item.parts,
								createdAt: message.createdAt,
								messageStreaming: streaming,
								processDisplay: props.processDisplay,
								toolWaits: props.toolWaits,
								ended: item.ended,
							}),
						);
					if (message.role === "assistant") {
						for (const part of item.parts) {
							const reply = clarificationReply(part, strings.value);
							if (reply) nodes.push(reply);
						}
					}
				} else {
					nodes.push(
						...renderPart(
							item.part,
							message.role,
							props.skills,
							props.mcpServers,
							strings.value,
							slots as never,
							props.multiAgent as ChatMultiAgent | undefined,
							props.onArtifactOpen,
							props.onArtifactDownload,
						),
					);
				}
			}
			// Chat 收到助手占位后会撤下列表尾部指示，正文首片到来前仍需显示进度。
			if ((streaming || message.status === "pending") && message.role === "assistant") {
				const awaitingClarification = parts.some(
					(part) => part.type === "tool" && part.name === clarificationFunctionName && part.status === "running",
				);
				const tail = parts.at(-1);
				const multiAgent = props.multiAgent as ChatMultiAgent | undefined;
				const executing =
					(!slots["sub-agent"] &&
						tail?.type === "sub-agent" &&
						multiAgent?.threads.some((thread) => thread.id === tail.threadId && isThreadRunning(thread.status))) ||
					(tail?.type === "tool" && tail.status === "running") ||
					(tail?.type === "reasoning" && tail.status === "streaming");
				const hasSummary = !slots.process && props.processDisplay === "compact" && tail && isProcessPart(tail);
				if (!hasSummary && (!executing || awaitingClarification))
					nodes.push(
						h(ProcessingIndicator, {
							className: "mt-1",
							label: awaitingClarification ? strings.value.awaitingClarification : undefined,
						}),
					);
			}
			const surface = surfaceClass(props.variant, message.role);
			const typography = workspaceUser
				? "text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)]"
				: "text-[length:var(--kit-text-body)] leading-[var(--kit-leading-body)]";
			const actions = renderActions(message, text, strings.value, props.onCopy);
			const footer = renderUserFooter(message, text, strings.value, props.onCopy);
			// 分片间距由正文容器统一控制，避免执行卡和澄清摘要的上下外边距叠加。
			const body =
				workspace && message.role === "assistant"
					? [h("div", { class: "flex min-w-0 flex-col gap-2 [&>*]:my-0" }, nodes), actions]
					: [...nodes, actions];
			const shell = h(
				"div",
				{
					class: `group/message relative flex min-w-0 ${workspace ? "" : "my-2"} ${message.role === "user" ? "justify-end" : "justify-start"}`,
				},
				[h("div", { class: `min-w-0 [overflow-wrap:anywhere] ${typography} ${surface}` }, body), footer],
			);
			if (!workspaceUser) return shell;
			const hasBody = parts.some((part) => part.type !== "text" || part.text.trim());
			if (!attachments.length && !status) return hasBody ? shell : null;
			return h("div", { class: "flex min-w-0 flex-col gap-1.5" }, [
				renderUserAttachments(attachments, slots.attachment),
				hasBody ? shell : null,
				status,
			]);
		};
	},
});
