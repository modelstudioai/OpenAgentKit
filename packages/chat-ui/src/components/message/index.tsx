import type { ChatMultiAgent } from "@openagentkit/sdk/chat";
import type { ChatMessage, MessagePart } from "@openagentkit/sdk/messages";
import {
	clarificationFunctionName,
	mcpInputMarkerRanges,
	parseSkillDirective,
	readClarificationReply,
} from "@openagentkit/sdk/protocol";
import { Fragment, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Actions, type ActionsFeedbackValue } from "../actions/index.tsx";
import { ArtifactCard } from "../artifact-card/index.tsx";
import { FileCard } from "../file-card/index.tsx";
import { ChevronDownIcon, CircleXIcon, InfoIcon } from "../icons/index.tsx";
import { resolveStrings, useKitLocale, withIdentifierBreaks } from "../kit-i18n/index.ts";
import { Markdown } from "../markdown/index.tsx";
import type { ToolWaits } from "../process/execution-group/compact.ts";
import { ExecutionGroup, isProcessPart, type ProcessPart } from "../process/execution-group/index.tsx";
import { isThreadRunning, SubAgentCard } from "../process/sub-agent-card/index.tsx";
import { ProcessingIndicator } from "../processing-indicator/index.tsx";
import { McpGlyph, SkillGlyph } from "../sender/index.tsx";
import { StreamingText } from "../streaming-text/index.tsx";
import messageStrings, { type MessageStrings } from "./strings.ts";

export { ArtifactCard } from "../artifact-card/index.tsx";
export { MessageHeader } from "../message-header/index.tsx";
export { ReasoningBlock } from "../process/reasoning-block/index.tsx";
export { ToolCallCard } from "../process/tool-call-card/index.tsx";
export { ProcessingIndicator } from "../processing-indicator/index.tsx";

function displayValue(value: unknown, fallback: string): string {
	if (typeof value === "string") return value;
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		return fallback;
	}
}

export type MessageProps = {
	processDisplay?: "detailed" | "compact";
	toolWaits?: ToolWaits;
	message: ChatMessage;
	/** workspace 使用右侧用户气泡与无外框的助手正文；默认保留双气泡。 */
	variant?: "default" | "workspace";
	onArtifactDownload?: (fileId: string) => void;
	/** 产物卡主操作（点名称打开预览）；与 onArtifactDownload 并列，缺一该入口不渲染。 */
	onArtifactOpen?: (fileId: string, contentType?: string) => void;
	onCopy?: (text: string) => void | Promise<void>;
	/** 子 Agent 卡的实时状态源；省略时不渲染 sub-agent 分片。 */
	multiAgent?: ChatMultiAgent;
	/** 当前 Agent 已绑定技能名；提供时用户气泡正文按协议 token 原位穿插还原技能 chip。 */
	skills?: string[];
	/** 当前正文可识别的 MCP 服务名；提供时用户气泡按 `@name` 输入标记原位穿插还原 MCP chip
	 *  （MCP 无协议 token 形态，正文保留的即输入标记，ADR-0016）。 */
	mcpServers?: string[];
	/** 助手消息头部（模型体验稿：头像 + 名称 + 时间）；省略时助手操作行回落显示时间。 */
	header?: ReactNode;
	/** 保留消息外壳，自定义正文。返回 undefined 时沿用内置分片渲染。 */
	renderMessageContent?: (message: ChatMessage) => ReactNode;
	/** 重新生成回调；提供时助手操作条出现重新生成按钮（模型体验稿渐进入口）。 */
	onRegenerate?: () => void;
	/** 反馈当前值（受控）；配合 onFeedbackChange 使用。 */
	feedback?: ActionsFeedbackValue;
	/** 反馈变更回调；提供时助手操作条出现赞/踩（模型体验稿渐进入口），重复点击取消。 */
	onFeedbackChange?: (value: ActionsFeedbackValue) => void;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<MessageStrings>;
};

/** bfal 稿折叠态保留的行数；正文 14/22 行高按实际渲染取值。 */
const COLLAPSED_LINES = 19;
const FALLBACK_LINE_HEIGHT = 22;

/** 用户气泡正文分段：技能按协议 token、MCP 按 `@name` 输入标记（无协议 token 形态，
 * ADR-0016），依原文位置穿插交错。 */
type UserTextSegment =
	| { kind: "text"; value: string }
	| { kind: "skill"; name: string }
	| { kind: "mcp"; name: string };

/** 先按位置切出 MCP 输入标记，各间隙文本再按已知技能名解析协议 token，得到依序分段；
 * 未知名标记与手打的未知 `/foo` 都按原文保留，两份名单都缺时返回 null（整段纯文本）。 */
function parseUserTextSegments(text: string, skills?: string[], mcpServers?: string[]): UserTextSegment[] | null {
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
 * 穿插还原对应 chip（ADR-0016）；未知名 token 与手打的未知 `/foo`、`@bar` 按原文显示，
 * 名单缺失时整段纯文本。键位按内容+出现序，不用数组序。超过 19 行折叠截断，出
 * 「显示更多 / 收起」开关（bfal 稿）。 */
function UserText({
	text,
	skills,
	mcpServers,
	strings,
}: {
	text: string;
	skills?: string[];
	mcpServers?: string[];
	strings: MessageStrings;
}) {
	const textRef = useRef<HTMLDivElement>(null);
	const [expanded, setExpanded] = useState(false);
	// 正文未超出折叠高度时不出开关；clamp 元素的 scrollHeight 仍是完整内容高度，展开态同样可判。
	const [overflow, setOverflow] = useState(false);
	const collapsed = overflow && !expanded;

	const measure = useCallback(() => {
		const el = textRef.current;
		if (!el) return;
		const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight) || FALLBACK_LINE_HEIGHT;
		setOverflow(el.scrollHeight > COLLAPSED_LINES * lineHeight + 1);
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: text 更新（流式追加/首渲染）需触发重新量高。
	useEffect(() => {
		const el = textRef.current;
		if (!el) return;
		measure();
		// 气泡宽度随容器变化会改变折行数，跟着重新量。
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, [measure, text]);

	const segments = parseUserTextSegments(text, skills, mcpServers);
	const body =
		!segments || segments.every((segment) => segment.kind === "text")
			? withIdentifierBreaks(text)
			: (() => {
					const counters = new Map<string, number>();
					return segments.map((segment) => {
						const base = segment.kind === "text" ? `text:${segment.value}` : `${segment.kind}:${segment.name}`;
						const occurrence = counters.get(base) ?? 0;
						counters.set(base, occurrence + 1);
						return segment.kind === "text" ? (
							<span key={`${base}#${occurrence}`}>{withIdentifierBreaks(segment.value)}</span>
						) : segment.kind === "skill" ? (
							<span
								key={`${base}#${occurrence}`}
								className="inline-flex min-h-6 items-center gap-2 rounded-[var(--kit-radius-chip)] bg-[var(--kit-skill-chip-bg)] px-2 align-baseline text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-skill-chip-fg)]"
							>
								<SkillGlyph className="size-3 shrink-0" />
								<span className="min-w-0">{withIdentifierBreaks(segment.name)}</span>
							</span>
						) : (
							<span
								key={`${base}#${occurrence}`}
								className="inline-flex min-h-6 items-center gap-2 rounded-[var(--kit-radius-chip)] bg-[var(--kit-skill-chip-bg)] px-2 align-baseline text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-skill-chip-fg)]"
							>
								<McpGlyph className="size-3 shrink-0" />
								<span className="min-w-0">{withIdentifierBreaks(segment.name)}</span>
							</span>
						);
					});
				})();
	return (
		<>
			<div ref={textRef} className={`whitespace-pre-wrap ${collapsed ? "line-clamp-19" : ""}`}>
				{body}
			</div>
			{overflow ? (
				<button
					type="button"
					onClick={() => setExpanded((previous) => !previous)}
					className="flex cursor-pointer items-center text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)] transition-colors hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
				>
					{expanded ? strings.collapse : strings.showMore}
					<ChevronDownIcon
						className={`ml-1 shrink-0 transition-transform duration-[var(--kit-duration-base)] ${expanded ? "rotate-180" : ""}`}
					/>
				</button>
			) : null}
		</>
	);
}

function MessageShell({
	role,
	variant,
	children,
	footer,
}: {
	role: ChatMessage["role"];
	variant: MessageProps["variant"];
	children: ReactNode;
	/** 绝对定位在气泡下方的悬停操作行；不占布局高度，悬停面是整行（group 挂在外层）。 */
	footer?: ReactNode;
}) {
	const workspace = variant === "workspace";
	const surface =
		role === "user"
			? `${workspace ? "max-w-[min(456px,90%)]" : "max-w-[min(456px,100%)]"} rounded-[var(--kit-radius-composer)_var(--kit-radius-chip)_var(--kit-radius-composer)_var(--kit-radius-composer)] bg-[var(--kit-user-bubble)] px-4 py-2.5 text-[var(--kit-user-bubble-fg)]`
			: `flex w-full min-w-0 flex-col ${workspace ? "gap-2" : "gap-4"}`;
	return (
		<div
			className={`group/message relative flex min-w-0 ${variant === "workspace" ? "" : "my-2"} ${role === "user" ? "justify-end" : "justify-start"}`}
		>
			<div
				className={`min-w-0 [overflow-wrap:anywhere] ${role === "user" ? "text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)]" : "text-[length:var(--kit-text-body)] leading-[var(--kit-leading-body)]"} ${surface}`}
			>
				{children}
			</div>
			{footer}
		</div>
	);
}

function MessageStatus({
	status,
	role,
	strings,
	workspace,
}: {
	status: "failed" | "interrupted";
	role: ChatMessage["role"];
	strings: MessageStrings;
	workspace: boolean;
}) {
	const label = role === "user" ? strings.sendFailed : strings.generationFailed;
	if (workspace) {
		const failed = status === "failed";
		const Icon = failed ? CircleXIcon : InfoIcon;
		return (
			<div
				role="status"
				className={`flex min-w-0 items-center text-[length:var(--kit-text-label)] leading-[var(--kit-leading-label)] ${role === "user" ? "justify-end gap-1" : "gap-2"} ${failed ? "text-[var(--kit-danger)]" : "text-[var(--kit-fg-muted)]"}`}
			>
				<span className={role === "user" ? "shrink-0" : "flex w-6 shrink-0 justify-center"}>
					<Icon size={16} />
				</span>
				{failed ? label : strings.interrupted}
			</div>
		);
	}
	if (status === "failed")
		return (
			// bfal 稿错误卡：浅红底 + 描边、圆角 8。
			<div className="w-full rounded-[var(--kit-radius-chip)] border border-[var(--kit-danger-border)] bg-[var(--kit-danger-bg)] px-4 py-3 leading-[var(--kit-leading-label)] text-[length:var(--kit-text-base)] text-[var(--kit-danger)]">
				{label}
			</div>
		);
	return (
		<span className="text-[length:var(--kit-text-label)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-tertiary)]">
			{strings.interrupted}
		</span>
	);
}

/** 悬停显隐参数：token 过渡（稿 0.2s）+ 键盘聚焦到行内时同显 + reduced-motion 降级；
 * 消息时间、用户消息操作行与助手操作条共用。 */
const HOVER_REVEAL =
	"opacity-0 [@media(hover:none)]:opacity-100 transition-opacity duration-[var(--kit-duration-md)] ease-[var(--kit-ease-out)] group-hover/message:opacity-100 group-focus-within/message:opacity-100 motion-reduce:transition-none";

/** 消息时间文本：本地时区 yyyy-mm-dd HH:mm（拍板格式），显式拼接不随宿主 locale 漂移。 */
function formatMessageTime(date: Date): string {
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 消息时间：跟在复制按钮后，悬停消息时淡入；无效时间不渲染。 */
function MessageTime({ createdAt }: { createdAt: string }) {
	const date = new Date(createdAt);
	if (Number.isNaN(date.getTime())) return null;
	return (
		<time
			dateTime={createdAt}
			className={`truncate text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] ${HOVER_REVEAL}`}
		>
			{formatMessageTime(date)}
		</time>
	);
}

function RenderPart({
	part,
	role,
	streamingTail,
	onArtifactDownload,
	onArtifactOpen,
	multiAgent,
	skills,
	mcpServers,
	strings,
}: {
	part: MessagePart;
	role: ChatMessage["role"];
	/** 流式中的最后一个正文块：套流式出字特效（多个渐变段会停在各自末行不动）。 */
	streamingTail?: boolean;
	onArtifactDownload?: (fileId: string) => void;
	onArtifactOpen?: (fileId: string, contentType?: string) => void;
	multiAgent?: ChatMultiAgent;
	skills?: string[];
	mcpServers?: string[];
	strings: MessageStrings;
}) {
	if (part.type === "text")
		return role === "user" ? (
			<UserText text={part.text} skills={skills} mcpServers={mcpServers} strings={strings} />
		) : (
			<StreamingText active={Boolean(streamingTail)}>
				<Markdown variant="prose">{part.text}</Markdown>
			</StreamingText>
		);
	if (part.type === "sub-agent")
		return (
			<SubAgentCard
				threadId={part.threadId}
				multiAgent={multiAgent}
				onArtifactDownload={onArtifactDownload}
				onArtifactOpen={onArtifactOpen}
			/>
		);
	if (part.type === "artifact")
		return (
			<ArtifactCard
				className="my-0! w-80!"
				filename={part.artifact.filename ?? part.artifact.file_id}
				contentType={part.artifact.content_type}
				size={part.artifact.size}
				onOpen={onArtifactOpen ? () => onArtifactOpen(part.artifact.file_id, part.artifact.content_type) : undefined}
				onDownload={onArtifactDownload ? () => onArtifactDownload(part.artifact.file_id) : undefined}
			/>
		);
	// 用户消息的附件卡与输入框附件同款；上传件不提供下载入口（本地已有原件），下载只给 artifact。
	if (part.type === "attachment") return <FileCard name={part.file.filename ?? part.file.file_id} className="mb-1.5" />;
	if (part.type === "unknown")
		return (
			<details className="text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]">
				<summary className="cursor-pointer">
					{strings.unrecognizedPrefix}
					{part.label}
				</summary>
				<pre className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
					{displayValue(part.value, strings.serializeFallback)}
				</pre>
			</details>
		);
	if (part.type === "status")
		return <div className="text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">{part.text}</div>;
	return null;
}

type RenderItem = { kind: "part"; part: MessagePart } | { kind: "run"; parts: ProcessPart[]; ended: boolean };

/** 连续的思考/工具分片折成一个执行容器；正文与其他分片打断分组，并标记该组执行已被正文终结。 */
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

function copyableText(message: ChatMessage): string {
	return message.parts
		.filter((part): part is Extract<MessagePart, { type: "text" }> => part.type === "text")
		.map((part) => part.text)
		.join("");
}

/** 模型体验稿助手操作条：hover 显隐（占位不脱离文档流），赞踩/重新生成按回调渐进出现；
 * 头部未提供时在操作行回落显示时间，避免默认形态丢失时序信息。 */
function AssistantActionBar({
	text,
	header,
	onCopy,
	onRegenerate,
	feedback,
	onFeedbackChange,
	createdAt,
	strings,
}: {
	text: string;
	header: ReactNode;
	onCopy?: (text: string) => void | Promise<void>;
	onRegenerate?: () => void;
	feedback?: ActionsFeedbackValue;
	onFeedbackChange?: (value: ActionsFeedbackValue) => void;
	createdAt?: string;
	strings: MessageStrings;
}) {
	return (
		<Actions aria-label={strings.actionsAriaLabel} className={`leading-[var(--kit-leading-caption)] ${HOVER_REVEAL}`}>
			<Actions.Copy text={text} onCopy={onCopy} className="py-1!" />
			{onFeedbackChange ? <Actions.Feedback value={feedback ?? "default"} onChange={onFeedbackChange} /> : null}
			{onRegenerate ? <Actions.Regenerate onRegenerate={onRegenerate} /> : null}
			{header == null && createdAt ? <MessageTime createdAt={createdAt} /> : null}
		</Actions>
	);
}

function ClarificationReply({
	part,
	strings,
}: {
	part: Extract<ProcessPart, { type: "tool" }>;
	strings: MessageStrings;
}) {
	if (part.status !== "done") return null;
	const reply = readClarificationReply(part.input, part.output);
	if (!reply) return null;
	return (
		<section
			aria-label={strings.clarificationAnswered}
			className="min-w-0 border-s-2 border-[var(--kit-border)] ps-3 text-[length:var(--kit-text-label)]"
		>
			<p className="font-medium text-[var(--kit-fg-muted)]">{strings.clarificationAnswered}</p>
			<dl className="mt-1 space-y-1">
				{reply.rows.map((row) => (
					<div key={row.id}>
						<dt className="text-[var(--kit-fg-muted)]">{row.prompt}</dt>
						<dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">
							{row.values.join(strings.clarificationChoiceSeparator)}
						</dd>
					</div>
				))}
				{reply.note && (
					<div>
						<dt className="text-[var(--kit-fg-muted)]">{strings.clarificationNote}</dt>
						<dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{reply.note}</dd>
					</div>
				)}
			</dl>
		</section>
	);
}

/** 连续增量仅在相邻且同类时合并，不跨工具或附件拼接。 */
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

function StreamingStatus({
	parts,
	strings,
	multiAgent,
}: {
	parts: MessagePart[];
	strings: MessageStrings;
	multiAgent?: ChatMultiAgent;
}) {
	if (
		parts.some((part) => part.type === "tool" && part.name === clarificationFunctionName && part.status === "running")
	)
		return <ProcessingIndicator label={strings.awaitingClarification} />;
	// 进行中的思考和工具已有自己的状态，避免在下一行重复显示「生成中」。
	const tail = parts.at(-1);
	if (tail?.type === "tool" && tail.status === "running") return null;
	if (tail?.type === "reasoning" && tail.status === "streaming") return null;
	if (
		tail?.type === "sub-agent" &&
		multiAgent?.threads.some((thread) => thread.id === tail.threadId && isThreadRunning(thread.status))
	)
		return null;
	return <ProcessingIndicator />;
}

function MessageContent({
	message,
	processDisplay,
	toolWaits,
	onArtifactDownload,
	onArtifactOpen,
	onCopy,
	multiAgent,
	skills,
	mcpServers,
	header,
	onRegenerate,
	feedback,
	onFeedbackChange,
	strings,
}: MessageProps & { strings: MessageStrings }) {
	const text = message.role === "assistant" && message.status === "done" ? copyableText(message) : "";
	const parts = mergeAdjacentParts(message.parts);
	const streaming = message.status === "streaming";
	// 执行组折叠后下标会改变。只在当前末尾确实在输出文字时显示光标。
	const tail = parts.at(-1);
	return (
		<>
			{groupProcessRuns(parts).map((item, index) =>
				item.kind === "run" ? (
					<Fragment key={item.parts[0]?.id ?? `run:${index}`}>
						<ExecutionGroup
							parts={item.parts}
							processDisplay={processDisplay}
							toolWaits={toolWaits}
							createdAt={message.createdAt}
							messageStreaming={streaming}
							ended={item.ended}
						/>
						{message.role === "assistant" &&
							item.parts.map((part) =>
								part.type === "tool" && part.name === clarificationFunctionName ? (
									<ClarificationReply key={part.id ?? part.toolId} part={part} strings={strings} />
								) : null,
							)}
					</Fragment>
				) : (
					// 分片新增挂载时一次性淡入；分片 id 稳定，快照替换复用同一 DOM，不会重放动画。
					<div key={item.part.id ?? `${message.id}:${index}`} className="animate-[var(--kit-animate-overlay-in)]">
						<RenderPart
							part={item.part}
							role={message.role}
							streamingTail={streaming && item.part === tail}
							onArtifactDownload={onArtifactDownload}
							onArtifactOpen={onArtifactOpen}
							multiAgent={multiAgent}
							skills={skills}
							mcpServers={mcpServers}
							strings={strings}
						/>
					</div>
				),
			)}
			{message.role === "assistant" &&
			(streaming || message.status === "pending") &&
			!(processDisplay === "compact" && tail && isProcessPart(tail)) ? (
				<StreamingStatus parts={parts} strings={strings} multiAgent={multiAgent} />
			) : null}
			{text.trim() ? (
				<AssistantActionBar
					text={text}
					header={header}
					onCopy={onCopy}
					onRegenerate={onRegenerate}
					feedback={feedback}
					onFeedbackChange={onFeedbackChange}
					createdAt={message.createdAt}
					strings={strings}
				/>
			) : null}
		</>
	);
}

function UserActions({ message, variant, onCopy, strings }: MessageProps & { strings: MessageStrings }) {
	if (message.status !== "done") return null;
	const text = copyableText(message);
	if (!text.trim()) return null;
	const workspace = variant === "workspace";
	return (
		<Actions
			aria-label={strings.actionsAriaLabel}
			className={`absolute top-full right-0 z-10 max-w-full flex-nowrap! ${workspace ? "leading-[var(--kit-leading-caption)]" : "pt-1"} ${HOVER_REVEAL}`}
		>
			<Actions.Copy text={text} onCopy={onCopy} iconOnly className={workspace ? "h-6 py-0!" : undefined} />
			{message.createdAt ? <MessageTime createdAt={message.createdAt} /> : null}
		</Actions>
	);
}

// 只有一张思考卡时，收起的执行组已标出同一终态。空消息或部分正文仍需要独立提示。
function statusInSummary(message: ChatMessage) {
	const onlyPart = message.parts.length === 1 ? message.parts[0] : undefined;
	return message.role === "assistant" && onlyPart?.type === "reasoning" && onlyPart.status === message.status;
}

export function Message(props: MessageProps) {
	const { message, variant = "default", header } = props;
	const strings = resolveStrings(messageStrings, useKitLocale(), props.strings);
	const user = message.role === "user";
	const workspaceUser = user && variant === "workspace";
	// 工作区中附件独立右对齐。仅附件时不画空气泡，失败/中断时仍保留状态。
	const attachments = workspaceUser ? message.parts.filter((part) => part.type === "attachment") : [];
	const body = attachments.length
		? { ...message, parts: message.parts.filter((part) => part.type !== "attachment") }
		: message;
	const { status: state } = message;
	const showsStatus = state === "failed" || state === "interrupted";
	const status =
		showsStatus && !statusInSummary(message) ? (
			<MessageStatus status={state} role={message.role} strings={strings} workspace={variant === "workspace"} />
		) : null;
	const customBody = props.renderMessageContent?.(message);
	const shell = (
		<MessageShell
			role={message.role}
			variant={variant}
			footer={user ? <UserActions {...props} strings={strings} /> : null}
		>
			{!user && header}
			{!workspaceUser && status}
			{customBody === undefined ? <MessageContent {...props} message={body} strings={strings} /> : customBody}
		</MessageShell>
	);
	if (!workspaceUser || (!attachments.length && !showsStatus)) return shell;
	const hasBody = body.parts.some((part) => part.type !== "text" || part.text.trim());
	return (
		<div className="flex min-w-0 flex-col gap-1.5">
			{attachments.length > 0 && (
				<div className="ml-auto flex max-w-[85%] flex-wrap animate-[var(--kit-animate-overlay-in)] justify-end gap-1.5 sm:max-w-[75%]">
					{attachments.map((part) => (
						<FileCard key={part.id ?? part.file.file_id} name={part.file.filename ?? part.file.file_id} />
					))}
				</div>
			)}
			{hasBody ? shell : null}
			{status}
		</div>
	);
}
