# 可编译示例

本页展示仓库中的示例源文件。
TypeScript 示例可按[复制组件和 Kit SDK](copy-in.md)用 `--example` 接入，脚本会生成相对导入路径。
Vue 示例的运行与源码接入方式见 Skill 正文。

## agent-icon.tsx

[源文件](../examples/agent-icon.tsx)

```tsx
import { isIconImageSource } from "@openagentpack/kit-chat-ui";

// 自定义图标布局时，复用统一的图片或文本判断规则。
export function AgentIcon({ icon }: { icon?: string }) {
	return <span aria-hidden>{isIconImageSource(icon) ? <img src={icon} alt="" /> : (icon ?? "🤖")}</span>;
}
```

## approval-card.tsx

[源文件](../examples/approval-card.tsx)

```tsx
import type { ChatToolApproval } from "@openagentkit/sdk/chat";
import type { ToolApprovalDecision } from "@openagentkit/sdk/protocol";
import { ToolApprovalCard } from "@openagentpack/kit-chat-ui";

export interface ApprovalCardProps {
	approval: ChatToolApproval;
	submitApproval: (decision: ToolApprovalDecision) => Promise<void>;
	refreshApprovals: () => Promise<void>;
	stop: () => void;
}

// 直接展示一项待审批请求，单击允许或拒绝即可提交。
// 有多项审批时使用 ToolApprovalGroup。
export function ApprovalCard({ approval, submitApproval, refreshApprovals, stop }: ApprovalCardProps) {
	return (
		<ToolApprovalCard approval={approval} onDecision={submitApproval} onRefresh={refreshApprovals} onStop={stop} />
	);
}
```

## approvals.tsx

[源文件](../examples/approvals.tsx)

```tsx
import type { ChatToolApproval } from "@openagentkit/sdk/chat";
import type { ToolApprovalDecision } from "@openagentkit/sdk/protocol";
import { ToolApprovalGroup } from "@openagentpack/kit-chat-ui";

export interface ApprovalListProps {
	approvals: ChatToolApproval[];
	submitApproval: (decision: ToolApprovalDecision) => Promise<void>;
	refreshApprovals: () => Promise<void>;
	stop: () => void;
}

// 传入 useChat 的 approvals、submitApproval、refreshApprovals 和 stop。
// 单击允许或拒绝即可提交。多项待审批请求横向分页，每次展示一张卡片。
// 审批有效性由后端校验。
export function ApprovalList({ approvals, submitApproval, refreshApprovals, stop }: ApprovalListProps) {
	if (approvals.length === 0) return null;
	return (
		<ToolApprovalGroup approvals={approvals} onDecision={submitApproval} onRefresh={refreshApprovals} onStop={stop} />
	);
}
```

## aside-panels.tsx

[源文件](../examples/aside-panels.tsx)

```tsx
import {
	AsidePanel,
	AsidePanelDivider,
	AsidePanelRow,
	AsidePanelRowButton,
	AsidePanelSection,
	AsideToggle,
	DesktopAside,
	SidebarCollapseHandle,
} from "@openagentpack/kit-chat-ui";
import { useState } from "react";

// 桌面组合示例。需要移动端抽屉时，由 Layout 组合响应式侧栏和资源面板。
export function AsidePanelsExample() {
	const [collapsed, setCollapsed] = useState(false);
	const [asideOpen, setAsideOpen] = useState(true);
	const [showSummary, setShowSummary] = useState(false);

	return (
		<div className="flex h-80" data-kit-appearance="workspace">
			<nav
				aria-label="会话导航"
				className={`relative shrink-0 border-r border-[var(--kit-border)] ${collapsed ? "w-14" : "w-40"}`}
			>
				<p className="truncate p-3">{collapsed ? "会话" : "调研会话"}</p>
				<SidebarCollapseHandle collapsed={collapsed} onToggle={() => setCollapsed((value) => !value)} />
			</nav>
			<section aria-label="会话详情" className="relative flex min-w-0 flex-1">
				<div className="min-w-0 flex-1 p-4 pt-16">
					{showSummary ? "调研摘要已汇总三份资料。" : "从资源面板打开调研摘要。"}
				</div>
				<AsideToggle
					open={asideOpen}
					onToggle={() => setAsideOpen((value) => !value)}
					openLabel="展开资源面板"
					closeLabel="收起资源面板"
				/>
				<DesktopAside open={asideOpen}>
					<AsidePanel title="会话资源">
						<AsidePanelSection title="智能体" divider={false}>
							<AsidePanelRow>调研助手</AsidePanelRow>
						</AsidePanelSection>
						<AsidePanelDivider />
						<AsidePanelSection title="会话产物" count={1} collapsible divider={false}>
							<AsidePanelRowButton aria-pressed={showSummary} onClick={() => setShowSummary((value) => !value)}>
								调研摘要
							</AsidePanelRowButton>
						</AsidePanelSection>
					</AsidePanel>
				</DesktopAside>
			</section>
		</div>
	);
}
```

## attachment-sender.tsx

[源文件](../examples/attachment-sender.tsx)

```tsx
import { mcpInputMarkerRanges, skillInputTokens } from "@openagentkit/sdk/protocol";
import {
	type AttachmentItem,
	Attachments,
	type AttachmentsRef,
	McpGlyph,
	Sender,
	type SenderRef,
	type SenderSelection,
	type SenderSkill,
	SkillGlyph,
	Suggestion,
} from "@openagentpack/kit-chat-ui";
import { useEffect, useRef, useState } from "react";

interface UploadedAttachment extends AttachmentItem {
	fileId?: string;
}

export interface AttachmentSenderProps {
	uploadFile: (file: File) => Promise<{ file_id: string }>;
	// 在应用回调中处理会话挂载，上传只得到文件引用。
	onSubmit: (text: string, fileIds: string[], skills?: string[]) => Promise<void>;
	skills?: SenderSkill[];
	mcpServers?: { name: string; description?: string }[];
	onStop: () => void;
	canSend: boolean;
	turnRunning: boolean;
}

const maxCount = 8;

export function AttachmentSender({
	uploadFile,
	onSubmit,
	onStop,
	canSend,
	turnRunning,
	skills,
	mcpServers,
}: AttachmentSenderProps) {
	const [draft, setDraft] = useState("");
	const [selection, setSelection] = useState<SenderSelection>({ start: 0, end: 0 });
	const sender = useRef<SenderRef>(null);
	const [files, setFiles] = useState<UploadedAttachment[]>([]);
	const [open, setOpen] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const attachments = useRef<AttachmentsRef>(null);
	const currentFiles = useRef(files);
	const mounted = useRef(false);
	const sending = useRef(false);

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	const updateFiles = (update: (previous: UploadedAttachment[]) => UploadedAttachment[]) => {
		if (!mounted.current) return;
		currentFiles.current = update(currentFiles.current);
		setFiles(currentFiles.current);
	};

	const selectFiles = (selected: File[]) => {
		if (turnRunning || sending.current) return;
		const accepted = selected.slice(0, Math.max(0, maxCount - currentFiles.current.length));
		const uploads = accepted.map((file) => ({
			file,
			item: {
				uid: crypto.randomUUID(),
				name: file.name,
				size: file.size,
				type: file.type,
				status: "uploading" as const,
			},
		}));
		updateFiles((previous) => [...previous, ...uploads.map(({ item }) => item)]);
		setOpen(true);
		setError(null);
		for (const { file, item } of uploads) {
			// 让应用上传函数抛出的同步异常也进入失败处理。
			void Promise.resolve()
				.then(() => uploadFile(file))
				.then(
					(result) =>
						updateFiles((previous) =>
							previous.map((entry) =>
								entry.uid === item.uid
									? { ...entry, fileId: result.file_id, status: "done", description: "已就绪" }
									: entry,
							),
						),
					() =>
						updateFiles((previous) =>
							previous.map((entry) =>
								entry.uid === item.uid
									? { ...entry, status: "error", description: "上传失败，请移除后重新选择。" }
									: entry,
							),
						),
				);
		}
	};

	const submit = async (text: string, selectedSkills?: string[]) => {
		const selected = currentFiles.current;
		if (
			!canSend ||
			turnRunning ||
			sending.current ||
			!text.trim() ||
			selected.some((file) => file.status !== "done" || !file.fileId)
		) {
			return;
		}
		sending.current = true;
		setSubmitting(true);
		setError(null);
		try {
			await onSubmit(
				text.trim(),
				selected.flatMap((file) => (file.fileId ? [file.fileId] : [])),
				selectedSkills,
			);
			if (!mounted.current) return;
			setDraft((current) => (current === text ? "" : current));
			const submitted = new Set(selected.map((file) => file.uid));
			updateFiles((previous) => previous.filter((file) => !submitted.has(file.uid)));
		} catch {
			if (mounted.current) setError("发送失败，已保留草稿和文件。");
		} finally {
			sending.current = false;
			if (mounted.current) setSubmitting(false);
		}
	};

	const filesBlocked = files.some((file) => file.status !== "done" || !file.fileId);
	const skillNames = skills?.map((skill) => skill.name) ?? [];
	const mcpNames = mcpServers?.map((server) => server.name) ?? [];

	return (
		<div className="flex flex-col gap-2" data-kit-appearance="workspace">
			<Suggestion
				block
				items={[
					...(skills ?? []).map((skill) => ({
						value: skill.name,
						label: skill.name,
						description: skill.description,
						icon: <SkillGlyph className="size-4" />,
					})),
					...(mcpServers ?? []).map((server) => ({
						value: server.name,
						label: server.name,
						description: server.description,
						icon: <McpGlyph className="size-4" />,
					})),
				]}
				value={draft}
				caret={selection.end}
				trigger="/"
				filter={(item, query) => {
					// MCP 是 @name 意图标记（ADR-0016），已插入的不重复候选。
					const inserted = mcpInputMarkerRanges(draft, mcpNames).map((marker) => marker.name);
					return (
						item.value.toLowerCase().startsWith(query.toLowerCase()) &&
						!skillInputTokens(draft, skillNames).includes(item.value) &&
						!inserted.includes(item.value)
					);
				}}
				onSelect={(_, item, context) => {
					if (!context) return;
					const end = draft[context.end] === " " ? context.end + 1 : context.end;
					const prefix = mcpNames.includes(item.value) ? "@" : "/";
					sender.current?.replaceRange(context.start, end, `${prefix}${item.value} `);
				}}
			>
				{({ onKeyDown, inputProps }) => (
					<Sender
						ref={sender}
						onSelectionChange={setSelection}
						onKeyDown={onKeyDown}
						inputProps={inputProps}
						variant="workspace"
						value={draft}
						skills={skills}
						mcpServers={mcpServers}
						onChange={setDraft}
						placeholder="输入消息或粘贴文件"
						loading={turnRunning}
						submitDisabled={!canSend || submitting || filesBlocked}
						onSubmit={(text, selectedSkills) => void submit(text, selectedSkills)}
						onCancel={onStop}
						onPasteFile={selectFiles}
						header={
							<Sender.Header title="附件" open={open} onOpenChange={setOpen}>
								<Attachments
									ref={attachments}
									items={files}
									maxCount={maxCount}
									disabled={turnRunning || submitting}
									onSelectFiles={selectFiles}
									onRemove={(item) => updateFiles((previous) => previous.filter((file) => file.uid !== item.uid))}
									placeholder={(type) => ({
										title: type === "drop" ? "松开以添加文件" : "选择文件",
										description: type === "inline" ? "选择、粘贴或拖放文件" : undefined,
									})}
								/>
							</Sender.Header>
						}
						prefix={
							<button
								type="button"
								disabled={turnRunning || submitting}
								onClick={() => {
									if (open) attachments.current?.select();
									else setOpen(true);
								}}
							>
								添加文件
							</button>
						}
						suffix={(_origin, { components }) =>
							turnRunning ? (
								<components.LoadingButton>停止</components.LoadingButton>
							) : (
								<components.SendButton>{submitting ? "发送中" : "发送"}</components.SendButton>
							)
						}
						footer={({ components }) => <components.ClearButton>清空输入</components.ClearButton>}
					/>
				)}
			</Suggestion>
			{error ? <p role="alert">{error}</p> : null}
		</div>
	);
}
```

## cascade-menu.tsx

[源文件](../examples/cascade-menu.tsx)

```tsx
import {
	CascadeMenu,
	CascadeMenuContent,
	CascadeMenuItem,
	CascadeMenuSeparator,
	CascadeMenuSub,
	CascadeMenuSubContent,
	CascadeMenuSubTrigger,
	CascadeMenuTrigger,
} from "@openagentpack/kit-chat-ui";

const PROJECTS = ["市场洞察", "增长实验", "客户成功"];

// 会话行尾「更多操作」级联菜单：224 宽弹层（w-56）、32 高条目、危险区前实线分隔线；
// 弹层右悬挂在正文上的偏移由 align/sideOffset/alignOffset 配置，二级子面板同。
export function SessionCascadeMenu() {
	return (
		<CascadeMenu>
			<CascadeMenuTrigger asChild>
				<button
					type="button"
					aria-label="更多操作"
					className="grid size-9 place-items-center rounded-[var(--kit-radius-sm)]"
				>
					<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className="size-4">
						<circle cx="5" cy="12" r="1.5" />
						<circle cx="12" cy="12" r="1.5" />
						<circle cx="19" cy="12" r="1.5" />
					</svg>
				</button>
			</CascadeMenuTrigger>
			<CascadeMenuContent className="w-56" alignOffset={48}>
				<CascadeMenuItem icon={<span aria-hidden="true">✏️</span>} onSelect={() => undefined}>
					重命名
				</CascadeMenuItem>
				<CascadeMenuItem icon={<span aria-hidden="true">📌</span>} onSelect={() => undefined}>
					置顶
				</CascadeMenuItem>
				<CascadeMenuSub>
					<CascadeMenuSubTrigger icon={<span aria-hidden="true">📂</span>}>移到项目</CascadeMenuSubTrigger>
					<CascadeMenuSubContent className="w-56">
						{PROJECTS.map((project) => (
							<CascadeMenuItem key={project} onSelect={() => undefined}>
								{project}
							</CascadeMenuItem>
						))}
					</CascadeMenuSubContent>
				</CascadeMenuSub>
				<CascadeMenuItem icon={<span aria-hidden="true">⬇️</span>} onSelect={() => undefined}>
					导出对话记录
				</CascadeMenuItem>
				<CascadeMenuItem
					icon={<span aria-hidden="true">📋</span>}
					onSelect={() => {
						void navigator.clipboard.writeText("session-id").catch(() => undefined);
					}}
				>
					复制 ID
				</CascadeMenuItem>
				<CascadeMenuItem icon={<span aria-hidden="true">🗄️</span>} onSelect={() => undefined}>
					归档
				</CascadeMenuItem>
				<CascadeMenuSeparator />
				<CascadeMenuItem danger icon={<span aria-hidden="true">🗑️</span>} onSelect={() => undefined}>
					永久删除
				</CascadeMenuItem>
			</CascadeMenuContent>
		</CascadeMenu>
	);
}
```

## chat-runtime.tsx

[源文件](../examples/chat-runtime.tsx)

```tsx
import { useChat } from "@openagentkit/sdk/chat/hooks";
import { Chat, type SenderSkill, ToolApprovalCard } from "@openagentpack/kit-chat-ui";
import { useState } from "react";

// 在已配置的 KitProvider 内渲染，并为 Layout 内容区设置有界高度。
// 接入自建后端时，同一组件也可使用 useChat({ sessionId, provider })。
export function SessionChat({ sessionId, skills }: { sessionId: string | null; skills?: SenderSkill[] }) {
	const chat = useChat(sessionId);
	const [error, setError] = useState<string | null>(null);
	const report = (cause: unknown) => setError(cause instanceof Error ? cause.message : "请求失败。");

	return (
		<div className="flex min-h-0 flex-1 flex-col" data-kit-appearance="workspace">
			{error || chat.streamError ? <p role="alert">{error ?? chat.streamError?.message}</p> : null}
			<Chat
				variant="workspace"
				messages={chat.messages}
				skills={skills}
				multiAgent={chat.multiAgent}
				scrollKey={sessionId}
				renderDockAction={({ atBottom, scrollToApprovals }) =>
					!atBottom && chat.approvals.length ? (
						<button type="button" onClick={scrollToApprovals}>
							查看待确认项
						</button>
					) : undefined
				}
				turnRunning={chat.turnRunning}
				canSend={chat.canSend}
				onSend={async (text, selectedSkills) => {
					setError(null);
					try {
						await chat.send(text, { skills: selectedSkills });
					} catch (cause) {
						report(cause);
						throw cause; // 让 Chat 在发送失败时保留草稿。
					}
				}}
				onStop={() => chat.stop().catch(report)}
				approvals={
					chat.approvals.length > 0
						? chat.approvals.map((approval) => (
								<ToolApprovalCard
									key={JSON.stringify([approval.batch_id, approval.call_id])}
									approval={approval}
									onDecision={chat.submitApproval}
									onRefresh={chat.refreshApprovals}
									onStop={() => void chat.stop().catch(report)}
								/>
							))
						: null
				}
			/>
		</div>
	);
}
```

## clarification-card.tsx

[源文件](../examples/clarification-card.tsx)

```tsx
import type { ClarificationCall, ClarificationResponse } from "@openagentkit/sdk/protocol";
import { ClarificationCard } from "@openagentpack/kit-chat-ui";

export function AskUser({
	call,
	respond,
}: {
	call: ClarificationCall;
	respond: (response: ClarificationResponse) => Promise<void>;
}) {
	return <ClarificationCard key={call.request_event_id} call={call} onResponse={respond} />;
}
```

## composer-menu.tsx

[源文件](../examples/composer-menu.tsx)

```tsx
import {
	IconStack,
	Menu,
	MenuContent,
	MenuItem,
	MenuLabel,
	MenuSeparator,
	MenuSub,
	MenuSubContent,
	MenuSubTrigger,
	MenuTrigger,
	PillButton,
	Switch,
} from "@openagentpack/kit-chat-ui";
import { useState } from "react";

const SKILLS = [
	{ id: "bpms", name: "BPMS 审批", description: "每当用户请求查询或处理审批单据时…" },
	{ id: "report", name: "报表生成", description: "根据当前会话数据生成图表与导出" },
];

const CONNECTORS = [
	{ id: "oa", name: "OA" },
	{ id: "crm", name: "CRM" },
];

// 业务输入框「添加」菜单：PillButton 触发，分组标题、二级技能、四段 anatomy 与行内开关组合。
// 行内开关是纯视觉用法：包 aria-hidden + pointer-events-none + tabIndex=-1，状态业务持有。
export function ComposerAddMenu() {
	return (
		<Menu>
			<MenuTrigger asChild>
				<PillButton>添加</PillButton>
			</MenuTrigger>
			<MenuContent className="w-80">
				<MenuLabel>选择知识库</MenuLabel>
				<MenuItem icon={<span aria-hidden="true">📘</span>} description="审批单据与制度文档" onSelect={() => undefined}>
					制度知识库
				</MenuItem>
				<MenuItem
					icon={<span aria-hidden="true">🔗</span>}
					trailing={
						<IconStack items={CONNECTORS.map((connector) => <span key={connector.id}>{connector.name}</span>)} />
					}
					onSelect={() => undefined}
				>
					连接器
				</MenuItem>
				<MenuSeparator dashed />
				<MenuSub>
					<MenuSubTrigger icon={<span aria-hidden="true">🧩</span>} description="把技能能力装配进当前会话">
						技能
					</MenuSubTrigger>
					<MenuSubContent>
						{SKILLS.map((skill) => (
							<MenuItem key={skill.id} description={skill.description} onSelect={() => undefined}>
								{skill.name}
							</MenuItem>
						))}
					</MenuSubContent>
				</MenuSub>
				<MenuSeparator />
				<MenuItem
					active
					onSelect={() => undefined}
					trailing={
						<span aria-hidden="true" className="pointer-events-none" tabIndex={-1}>
							<Switch checked />
						</span>
					}
				>
					联网搜索
				</MenuItem>
			</MenuContent>
		</Menu>
	);
}

// 独立受控开关：状态业务持有，组件只回传 onCheckedChange。
export function ModelDetailToggle() {
	const [detail, setDetail] = useState(false);
	return (
		<div className="flex items-center gap-2 text-[length:var(--kit-text-label)] text-[var(--kit-fg)]">
			<span>展示模型明细</span>
			<Switch checked={detail} onCheckedChange={setDetail} aria-label="展示模型明细" />
		</div>
	);
}
```

## content.tsx

[源文件](../examples/content.tsx)

```tsx
import type { ChatMessage, MessagePart } from "@openagentkit/sdk/messages";
import {
	Actions,
	ActionsCopy,
	ActionsFeedback,
	type ActionsFeedbackValue,
	ActionsRegenerate,
	ArtifactCard,
	ArtifactPreviewProvider,
	AttachmentFileCard,
	type AttachmentItem,
	Attachments,
	CodeHighlighter,
	FileCard,
	Markdown,
	Mermaid,
	Message,
	MessageHeader,
	MessageList,
	ReasoningBlock,
	SenderHeader,
	ToolCallCard,
} from "@openagentpack/kit-chat-ui";
import { useState } from "react";

export interface ContentExamplesProps {
	messages: ChatMessage[];
	tool: Extract<MessagePart, { type: "tool" }>;
	attachment: AttachmentItem;
	onDownload: (fileId: string) => void;
	onCopy: (text: string) => Promise<void>;
}

// 在高度有界的容器内渲染消息列表。
export function ContentExamples({ messages, tool, attachment, onDownload, onCopy }: ContentExamplesProps) {
	const [feedback, setFeedback] = useState<ActionsFeedbackValue>("default");
	const message = messages[0];
	const onRegenerate = () => {
		// 重新生成的请求逻辑由调用方实现。
	};
	return (
		<div className="flex flex-col gap-3" data-kit-appearance="workspace">
			{message ? (
				<Message variant="workspace" message={message} onArtifactDownload={onDownload} onCopy={onCopy} />
			) : null}
			<MessageHeader avatarUrl="/brand/logo.svg" name="智能体" time="14:30" />
			<div className="flex h-full min-h-0 flex-col">
				<MessageList
					variant="workspace"
					messages={messages}
					autoScroll={false}
					onArtifactDownload={onDownload}
					onCopy={onCopy}
					renderMessageHeader={(item) =>
						item.role === "assistant" ? <MessageHeader name="智能体" time="14:30" /> : null
					}
					empty={<p>暂无消息</p>}
				/>
			</div>
			<ReasoningBlock text="先比较已获得的证据，再给出回答。" status="done" />
			<ToolCallCard part={tool} />
			<ArtifactPreviewProvider canPreview={(_, contentType) => contentType === "application/pdf"}>
				<ArtifactCard
					filename="report.pdf"
					contentType="application/pdf"
					onDownload={() => onDownload("output-report")}
				/>
			</ArtifactPreviewProvider>
			<FileCard name="notes.txt" onDownload={() => onDownload("notes")} />
			<Markdown>
				{"## 结果\n\n下面是经过**净化**的 Markdown 表格。\n\n| 项目 | 状态 |\n| --- | --- |\n| 报告 | 已就绪 |"}
			</Markdown>
			<CodeHighlighter lang="typescript" header="示例代码" showLineNumbers>
				{'const status: string = "ready";'}
			</CodeHighlighter>
			<Mermaid header="请求流程" defaultRenderType="image">
				{"flowchart LR\n  User[用户] --> Backend[后端]\n  Backend --> Agent[智能体]"}
			</Mermaid>
			<Actions
				aria-label="回复操作"
				items={[{ key: "download", label: "下载报告", onItemClick: () => onDownload("output-report") }]}
			>
				<Actions.Copy text="报告已完成。" onCopy={onCopy} label="复制回答" />
				<Actions.Feedback value={feedback} onChange={setFeedback} />
				<Actions.Regenerate onRegenerate={onRegenerate} />
			</Actions>
			{/* 按需导入时也可使用等效的独立导出。 */}
			<ActionsCopy text="另一段摘录。" onCopy={onCopy} label="复制摘录" />
			<ActionsFeedback value={feedback} onChange={setFeedback} />
			<ActionsRegenerate onRegenerate={onRegenerate} />
			<SenderHeader title="已准备的文件" open closable={false}>
				<Attachments.FileCard item={attachment} />
				<AttachmentFileCard item={attachment} />
			</SenderHeader>
			<p role="status">当前反馈为 {feedback}。持久化由调用方负责。</p>
		</div>
	);
}
```

## custom-strings.tsx

[源文件](../examples/custom-strings.tsx)

```tsx
import {
	formatKitStrings,
	resolveStrings,
	senderStrings,
	useKitLocale,
	useKitStrings,
	withIdentifierBreaks,
} from "@openagentpack/kit-chat-ui";

// 自定义文案：读取当前语言与词典，再叠加调用方的局部覆盖。
export function SendLabel() {
	const locale = useKitLocale();
	const strings = useKitStrings(senderStrings);
	const merged = resolveStrings(senderStrings, locale, { send: `${strings.send} →` });
	return <span title={formatKitStrings("{{count}} 个草稿", { count: 2 })}>{merged.send}</span>;
}

// 工具名较长时允许在下划线后换行，悬停提示仍然使用完整原文。
export function ToolName({ name }: { name: string }) {
	return (
		<span className="min-w-0 [overflow-wrap:anywhere]" title={name}>
			{withIdentifierBreaks(name)}
		</span>
	);
}
```

## deploy-promo.tsx

[源文件](../examples/deploy-promo.tsx)

```tsx
import { DeployPromoCard } from "@openagentpack/kit-chat-ui";

export interface DeployPromoUsageProps {
	mascotSrc: string;
	onDownload: () => void;
	onGithub: () => void;
}

// 文案、插画与跳转都由调用方提供，组件只负责结构与关闭态。
export function DeployPromoUsage(props: DeployPromoUsageProps) {
	return (
		<DeployPromoCard
			mascotSrc={props.mascotSrc}
			title="部署你自己的 Agent 解决方案"
			description="一条命令把 Agent 跑在你的环境里，数据与模型都留在本地。"
			actionLabel="下载部署"
			onAction={props.onDownload}
			onGithub={props.onGithub}
			dismissedKey="demo.deployPromo.dismissed"
		/>
	);
}
```

## discovery-usage.tsx

[源文件](../examples/discovery-usage.tsx)

```tsx
import type { PlazaCategory, PlazaEntry } from "@openagentkit/sdk/protocol";
import { ActivityHeatmap, CategoryTabs, MeterBar, PlazaCard, type PlazaTabId } from "@openagentpack/kit-chat-ui";

export interface DiscoveryUsageProps {
	entries: PlazaEntry[];
	categories: { id: PlazaCategory; name: string; count: number }[];
	active: PlazaTabId;
	onCategoryChange: (next: PlazaTabId) => void;
	onOpen: (slug: string) => void;
	used: number;
	limit: number;
	unlimited: boolean;
	days: { day: string; turns: number }[];
}

// 调用方通过 Hook 获取数据，并负责筛选、导航和额度策略。
export function DiscoveryUsage(props: DiscoveryUsageProps) {
	return (
		<section>
			<CategoryTabs categories={props.categories} active={props.active} onChange={props.onCategoryChange} />
			<div className="grid gap-4">
				{props.entries.map((entry) => (
					<PlazaCard key={entry.slug} entry={entry} onOpen={props.onOpen} />
				))}
			</div>
			<h2>月度用量</h2>
			<MeterBar value={props.used} max={props.limit} unlimited={props.unlimited} />
			<ActivityHeatmap days={props.days} />
		</section>
	);
}
```

## general.tsx

[源文件](../examples/general.tsx)

```tsx
import type { ChatMultiAgent } from "@openagentkit/sdk/chat";
import type { ChatMessage } from "@openagentkit/sdk/messages";
import type { AgentSummary, SessionSummary } from "@openagentkit/sdk/protocol";
import {
	AgentHeader,
	Chat,
	ConfirmDialog,
	DeployPromoCard,
	EmptyState,
	ErrorState,
	Layout,
	LoginFields,
	LoginLayout,
	Menu,
	MenuContent,
	MenuItem,
	MenuSeparator,
	MenuTrigger,
	MessageAnchorRail,
	MessageListSkeleton,
	MessageViewport,
	message,
	NotificationViewport,
	PromptDialog,
	SessionList,
	SessionSearchDialog,
	SessionSidebar,
	StatusIndicator,
	SubAgentPanel,
	ThreadPanel,
	Tooltip,
	useNotifications,
} from "@openagentpack/kit-chat-ui";
import { useEffect, useRef, useState } from "react";

export function DesktopDownload({ mascotSrc, onDownload }: { mascotSrc: string; onDownload: () => void }) {
	return (
		<DeployPromoCard
			mascotSrc={mascotSrc}
			title="使用桌面客户端"
			description="在桌面应用中打开你的会话。"
			actionLabel="下载客户端"
			onAction={onDownload}
			ariaLabel="桌面客户端"
			closeAriaLabel="关闭下载提示"
			dismissedKey="demo.desktopDownload.dismissed"
		/>
	);
}

export interface GeneralComponentsProps {
	agent: AgentSummary;
	agents?: AgentSummary[];
	onPickAgent?: (slug: string) => void;
	sessions: SessionSummary[];
	sessionId: string | null;
	messages: ChatMessage[];
	multiAgent?: ChatMultiAgent;
	connected: boolean;
	turnRunning: boolean;
	canSend: boolean;
	onSelect: (sessionId: string) => void;
	onCreate: () => void;
	onSend: (text: string) => Promise<void>;
	onStop: () => Promise<void>;
	onDownload: (fileId: string) => void;
	onCopy: (text: string) => Promise<void>;
	onRetry: () => void;
}

export function GeneralComponents(props: GeneralComponentsProps) {
	const [searchInput, setSearchInput] = useState("");
	return (
		<div className="h-dvh" data-kit-appearance="workspace">
			<Layout
				sidebarLabel="导航"
				header={(menuToggle) => (
					<AgentHeader
						compact
						leading={menuToggle}
						agent={props.agent}
						agents={props.agents}
						onPickAgent={props.onPickAgent}
						actions={<StatusIndicator variant="badge" connected={props.connected} turnRunning={props.turnRunning} />}
					/>
				)}
				sidebar={({ closeSidebar, closeButton }) => (
					<aside className="flex min-h-0 w-64 shrink-0 flex-col border-r border-[var(--kit-border-subtle)] bg-[var(--kit-bg-subtle)]">
						<div className="flex min-h-16 shrink-0 items-center gap-3 px-5 py-3">
							<span className="min-w-0 flex-1 truncate font-semibold">工作台</span>
							{closeButton}
						</div>
						<button
							type="button"
							onClick={() => {
								closeSidebar();
								props.onCreate();
							}}
							className="mx-3 mb-1 min-h-10 shrink-0 rounded-[var(--kit-radius-sm)] border border-dashed border-[var(--kit-border)] px-3 text-sm text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:border-[var(--kit-border)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
						>
							新建会话
						</button>
						<SessionSidebar
							groups={[
								{ id: props.agent.slug, name: props.agent.display_name, sessions: props.sessions, initialized: true },
							]}
							recent={{ sessions: props.sessions, initialized: true }}
							activeId={props.sessionId}
							searchInput={searchInput}
							onSearchInput={setSearchInput}
							onSelect={(session) => {
								closeSidebar();
								props.onSelect(session.session_id);
							}}
						/>
					</aside>
				)}
			>
				{/* 可选简洁模式，省略 processDisplay 时沿用详细时间线。 */}
				<Chat
					processDisplay="compact"
					variant="workspace"
					messages={props.messages}
					multiAgent={props.multiAgent}
					scrollKey={props.sessionId}
					canSend={props.canSend}
					turnRunning={props.turnRunning}
					onSend={props.onSend}
					onStop={props.onStop}
					onArtifactDownload={props.onDownload}
					onCopy={props.onCopy}
					empty={<EmptyState title="开始对话" hint="发送第一条消息。" />}
				/>
			</Layout>
		</div>
	);
}

// 兼容已投影好的消息。使用 Chat 的 multiAgent 浏览子 Agent 及分页历史。
export function LegacyThreadMessages({ threads }: { threads: Record<string, ChatMessage[]> }) {
	return <ThreadPanel threads={threads} />;
}

// 独立使用锚点轨道时由调用方管理状态。MessageList.anchorRail 可派生回合，
// 随滚动更新当前锚点，并在其容器内跳转。
export function ConversationAnchors() {
	const [active, setActive] = useState(0);
	return (
		<div className="relative h-72">
			<MessageAnchorRail
				items={[
					{ label: "总结报告", summary: "采用批处理后，延迟降低了 40%。" },
					{ label: "翻译结论", summary: "执行了 2 次工具调用。" },
					{ label: "起草大纲", summary: "大纲涵盖背景、发布计划和待解决的问题。" },
				]}
				activeIndex={active}
				onSelect={setActive}
			/>
		</div>
	);
}

// 成功轻提示：动作成功后 message.success 顶部居中提示，5 秒自动到期。
export function SessionDeletionFeedback({ sessionId }: { sessionId: string | null }) {
	const lastSessionRef = useRef<string | null>(null);
	useEffect(() => {
		if (!sessionId || lastSessionRef.current === sessionId) return;
		lastSessionRef.current = sessionId;
		message.success({ title: "会话已删除" });
	}, [sessionId]);
	return null;
}

// 切换会话后，尚无消息且流未连接时，在 MessageList.empty 中渲染骨架屏。
export function SessionLoadingSkeleton() {
	return (
		<div className="mx-auto w-full max-w-[var(--kit-chat-width)] p-4">
			<MessageListSkeleton />
		</div>
	);
}

// 文字确实被截断时才显示提示浮层。
export function OverflowTooltip() {
	return (
		<p className="w-64">
			<Tooltip
				className="block truncate"
				content="这是一个超出列表行宽度的完整会话标题，用于查看截断后的提示效果"
				overflowOnly
			>
				这是一个超出列表行宽度的完整会话标题，用于查看截断后的提示效果
			</Tooltip>
		</p>
	);
}

// SessionList 也可放入调用方管理的移动端抽屉或详情面板。
export function SessionNavigation(props: Pick<GeneralComponentsProps, "sessions" | "sessionId" | "onSelect">) {
	return (
		<SessionList
			variant="workspace"
			sessions={props.sessions}
			activeId={props.sessionId}
			onSelect={(session) => props.onSelect(session.session_id)}
		/>
	);
}

// 全量检索弹窗：侧栏搜索框传 onOpenSearch 变触发按钮，query 与 items 接防抖后的后端检索。
export function SessionSearchEntry(props: Pick<GeneralComponentsProps, "sessions" | "onSelect">) {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const keyword = query.trim().toLowerCase();
	const items = props.sessions
		.filter(
			(session) => !keyword || session.title?.toLowerCase().includes(keyword) || session.agent_slug.includes(keyword),
		)
		.map((session) => ({
			id: session.session_id,
			title: session.title || session.agent_slug,
			meta: session.agent_slug,
			date: session.last_event_at?.slice(0, 10) ?? session.created_at.slice(0, 10),
		}));
	return (
		<aside className="flex min-h-0 w-72 flex-col border-r border-[var(--kit-border-subtle)] bg-[var(--kit-bg-subtle)]">
			<SessionSidebar
				groups={[
					{ id: props.sessions[0]?.agent_slug ?? "agent", name: "助手", sessions: props.sessions, initialized: true },
				]}
				recent={{ sessions: props.sessions, initialized: true }}
				activeId={null}
				onOpenSearch={() => setOpen(true)}
				onSelect={(session) => props.onSelect(session.session_id)}
			/>
			<SessionSearchDialog
				open={open}
				onOpenChange={(next) => {
					setOpen(next);
					if (!next) setQuery("");
				}}
				query={query}
				onQueryChange={setQuery}
				items={items}
				onSelect={(item) => props.onSelect(item.id)}
			/>
		</aside>
	);
}

export function ConnectionFailure({ onRetry }: Pick<GeneralComponentsProps, "onRetry">) {
	return <ErrorState hideHeading message="连接失败，已保留草稿。" onRetry={onRetry} />;
}

// 用命令菜单选择附件类型，每项将自己的 accept 过滤条件交给调用方的选择器。
export function AttachmentMenu({ onPick }: { onPick: (accept?: string) => void }) {
	return (
		<Menu>
			<MenuTrigger asChild>
				<button type="button">添加附件</button>
			</MenuTrigger>
			<MenuContent>
				<MenuItem onSelect={() => onPick("image/*")}>上传图片</MenuItem>
				<MenuItem onSelect={() => onPick("video/*")}>上传视频</MenuItem>
				<MenuSeparator />
				<MenuItem onSelect={() => onPick()}>上传文件</MenuItem>
			</MenuContent>
		</Menu>
	);
}

// 此示例重置本地预览。真实删除须先获取计划，并持有与计划匹配的确认令牌。
export function ConfirmationPreview() {
	const [open, setOpen] = useState(false);
	const [resets, setResets] = useState(0);
	return (
		<div>
			<button type="button" onClick={() => setOpen(true)}>
				重置预览
			</button>
			<p role="status">已重置 {resets} 次</p>
			{open ? (
				<ConfirmDialog
					title="重置此预览？"
					body="此操作只清除本地预览状态。"
					confirmLabel="重置预览"
					cancelLabel="保留预览"
					danger={false}
					onCancel={() => setOpen(false)}
					onConfirm={() => {
						setResets((value) => value + 1);
						setOpen(false);
					}}
				/>
			) : null}
		</div>
	);
}

// 重命名类改值弹窗：预填全选，同值或空值视为未变更（确认不可用），业务回调由调用方执行。
export function PromptDialogPreview() {
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("调研任务");
	return (
		<div>
			<button type="button" onClick={() => setOpen(true)}>
				重命名任务
			</button>
			<p role="status">当前名称：{name}</p>
			{open ? (
				<PromptDialog
					title="重命名任务"
					initialValue={name}
					placeholder="输入任务名称"
					onCancel={() => setOpen(false)}
					onConfirm={(value) => {
						setName(value);
						setOpen(false);
					}}
				/>
			) : null}
		</div>
	);
}

// 轻提示展示操作结果，错误通知卡由 useNotifications 持有和关闭。
export function ToastPreview() {
	const { notifications, push, dismiss } = useNotifications();
	return (
		<div>
			<button
				type="button"
				onClick={() => push({ title: "下载失败，请稍后重试", description: "文件不存在或已过期，无法下载" })}
			>
				模拟下载失败
			</button>
			<button type="button" onClick={() => message.success({ title: "已保存" })}>
				模拟保存成功
			</button>
			<MessageViewport />
			<NotificationViewport notifications={notifications} onDismiss={dismiss} />
		</div>
	);
}

// 资源侧栏按子 Agent 显示名去重。点击任务行在弹窗中打开该次派发的事件时间线，
// 子线程历史独立于主消息流的分页。
function panelThread(overrides: Partial<ChatMultiAgent["threads"][number]>): ChatMultiAgent["threads"][number] {
	return {
		id: "sthr_preview",
		name: "调研助手",
		status: "idle",
		messages: [],
		loading: false,
		error: null,
		nextPageToken: null,
		historyAvailable: true,
		loaded: true,
		...overrides,
	};
}

export function SubAgentPanelPreview() {
	const multiAgent: ChatMultiAgent = {
		selectedThreadId: null,
		threads: [
			panelThread({
				id: "sthr_slide",
				name: "演示文稿助手",
				status: "running",
				task: "根据已批准的大纲起草一份 12 页的演示文稿",
				messages: [
					{
						id: "m1",
						role: "assistant",
						status: "done",
						parts: [
							{
								type: "reasoning",
								text: "先梳理演示文稿大纲，再补充每页内容。",
								status: "done",
								startedAt: "2026-11-03T00:00:01Z",
							},
							{ type: "text", text: "第 1 至 3 页已完成。" },
						],
					},
				],
			}),
			panelThread({
				id: "sthr_price",
				task: "比较国内 API 的价格和额度",
				createdAt: "2026-11-03T00:00:00Z",
				endedAt: "2026-11-03T00:00:48Z",
			}),
		],
		loading: false,
		error: null,
		selectThread: () => undefined,
		refreshThreads: async () => undefined,
		loadThreadEvents: async () => undefined,
	};
	return <SubAgentPanel multiAgent={multiAgent} />;
}

export function LoginExample({
	submit,
	translate,
}: {
	submit: (user: string, password: string) => void;
	translate: (key: string) => string;
}) {
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	return (
		<LoginLayout t={translate} language={null}>
			<form
				onSubmit={(event) => {
					event.preventDefault();
					submit(username, password);
				}}
			>
				<LoginFields t={translate} dual={false} state={{ username, password, setUsername, setPassword, busy: false }} />
			</form>
		</LoginLayout>
	);
}
```

## icons.tsx

[源文件](../examples/icons.tsx)

```tsx
import {
	ArchiveIcon,
	ArrowsDiagonalIcon,
	ArrowsDiagonalMinimize2Icon,
	BookIcon,
	BrainIcon,
	BrandBilibiliIcon,
	BrandGithubIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	CircleCheckFilledIcon,
	CircleCheckIcon,
	CircleXIcon,
	ClipboardIcon,
	CodeIcon,
	CopyIcon,
	DownloadIcon,
	EditIcon,
	ExitFullscreenIcon,
	FileDescriptionIcon,
	FileTypeIcon,
	fileIconType,
	InfoIcon,
	LayoutSidebarRightCollapseIcon,
	PackageIcon,
	PaperclipIcon,
	PinnedIcon,
	PlayerPlayIcon,
	PreviewIcon,
	RefreshIcon,
	SearchIcon,
	SettingsIcon,
	SidebarCollapseIcon,
	SidebarExpandIcon,
	TextRecognitionIcon,
	ToolIcon,
	TrashIcon,
	WorldIcon,
	XIcon,
} from "@openagentpack/kit-chat-ui";

/** 图标默认继承父级文字色；color 可显式覆盖，推荐传冻结 token。 */
export function IconGallery() {
	return (
		<div className="grid w-fit grid-cols-2 gap-x-6 gap-y-2 text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]">
			<span className="flex items-center gap-2">
				<SearchIcon size={16} />
				放大镜
			</span>
			<span className="flex items-center gap-2">
				<SettingsIcon size={16} />
				齿轮
			</span>
			<span className="flex items-center gap-2">
				<EditIcon size={16} />
				编辑
			</span>
			<span className="flex items-center gap-2">
				<PaperclipIcon size={16} />
				回形针
			</span>
			<span className="flex items-center gap-2">
				<FileDescriptionIcon size={16} />
				文档
			</span>
			<span className="flex items-center gap-2">
				<BookIcon size={16} />
				书本
			</span>
			<span className="flex items-center gap-2">
				<BrainIcon size={16} />
				大脑
			</span>
			<span className="flex items-center gap-2">
				<WorldIcon size={16} />
				地球
			</span>
			<span className="flex items-center gap-2">
				<TextRecognitionIcon size={16} />
				取景文字
			</span>
			<span className="flex items-center gap-2">
				<ToolIcon size={16} />
				扳手
			</span>
			<span className="flex items-center gap-2">
				<PackageIcon size={20} />
				包裹
			</span>
			<span className="flex items-center gap-2">
				<LayoutSidebarRightCollapseIcon size={16} />
				侧栏收起
			</span>
			<span className="flex items-center gap-2">
				<SidebarCollapseIcon size={16} />
				侧栏收起（分栏方块）
			</span>
			<span className="flex items-center gap-2">
				<SidebarExpandIcon size={16} />
				侧栏展开（分栏方块）
			</span>
			<span className="flex items-center gap-2">
				<BrandBilibiliIcon size={16} />
				电视
			</span>
			<span className="flex items-center gap-2">
				<BrandGithubIcon size={16} />
				GitHub
			</span>
			<span className="flex items-center gap-2">
				<ChevronDownIcon size={16} />
				展开收起（向下）
			</span>
			<span className="flex items-center gap-2">
				<ChevronRightIcon size={16} />
				折叠标记（朝右）
			</span>
			<span className="flex items-center gap-2">
				<DownloadIcon size={16} />
				下载
			</span>
			<span className="flex items-center gap-2">
				<CodeIcon size={16} />
				代码
			</span>
			<span className="flex items-center gap-2">
				<CopyIcon size={16} />
				复制
			</span>
			<span className="flex items-center gap-2">
				<RefreshIcon size={16} />
				刷新
			</span>
			<span className="flex items-center gap-2">
				<PlayerPlayIcon size={16} />
				预览
			</span>
			<span className="flex items-center gap-2">
				<PreviewIcon size={16} />
				眼睛（预览）
			</span>
			<span className="flex items-center gap-2">
				<ArrowsDiagonalIcon size={16} />
				全屏
			</span>
			<span className="flex items-center gap-2">
				<ArrowsDiagonalMinimize2Icon size={16} />
				退出全屏
			</span>
			<span className="flex items-center gap-2">
				<XIcon size={16} />
				关闭
			</span>
			<span className="flex items-center gap-2">
				<CircleCheckFilledIcon size={16} color="var(--kit-fg)" />
				完成（实心）
			</span>
			<span className="flex items-center gap-2">
				<TrashIcon size={16} color="var(--kit-danger)" />
				删除
			</span>
			<span className="flex items-center gap-2">
				<ArchiveIcon size={16} />
				归档
			</span>
			<span className="flex items-center gap-2">
				<PinnedIcon size={16} />
				置顶
			</span>
			<span className="flex items-center gap-2">
				<ClipboardIcon size={16} />
				剪贴板
			</span>
			<span className="flex items-center gap-2">
				<CircleCheckIcon size={16} color="var(--kit-success)" />
				成功
			</span>
			<span className="flex items-center gap-2">
				<CircleXIcon size={16} color="var(--kit-danger)" />
				失败
			</span>
			<span className="flex items-center gap-2">
				<InfoIcon size={16} />
				说明
			</span>
			<span className="flex items-center gap-2">
				<ExitFullscreenIcon size={16} />
				退出预览全屏
			</span>
			<span className="flex items-center gap-2">
				<FileTypeIcon type={fileIconType("季度报告.pdf") ?? "file"} size={16} />
				PDF 文件（彩色）
			</span>
			<span className="flex items-center gap-2">
				<FileTypeIcon type="file" size={16} />
				未知类型（兜底）
			</span>
			<span className="flex items-center gap-2">
				<FileTypeIcon type="xlsx" size={16} />
				XLSX 文件（彩色）
			</span>
		</div>
	);
}

export function IconToolbar() {
	return (
		<div className="flex items-center gap-1">
			<button
				type="button"
				aria-label="搜索"
				className="grid size-8 place-items-center rounded-[var(--kit-radius-control)] hover:bg-[var(--kit-bg-subtle)]"
			>
				<SearchIcon size={16} />
			</button>
			<button
				type="button"
				aria-label="上传附件"
				className="grid size-8 place-items-center rounded-[var(--kit-radius-control)] hover:bg-[var(--kit-bg-subtle)]"
			>
				<PaperclipIcon size={16} />
			</button>
			<button
				type="button"
				aria-label="删除"
				className="grid size-8 place-items-center rounded-[var(--kit-radius-control)] hover:bg-[var(--kit-bg-subtle)]"
			>
				<TrashIcon size={16} color="var(--kit-danger)" />
			</button>
		</div>
	);
}
```

## layout.tsx

[源文件](../examples/layout.tsx)

```tsx
import type { AgentSummary, SessionSummary } from "@openagentkit/sdk/protocol";
import { AgentHeader, Chat, Layout, SessionSidebar } from "@openagentpack/kit-chat-ui";
import { type ComponentProps, type ReactNode, useState } from "react";

export interface WorkspaceLayoutProps {
	agent: AgentSummary | null;
	sessions: SessionSummary[];
	sessionId: string | null;
	onSelect: (sessionId: string) => void;
	onCreate: () => void;
	onOpenUsage: () => void;
	account?: ReactNode;
	dialogs?: ReactNode;
	resources?: ReactNode;
	// 将选中会话的 Chat 作为 children 传入。
	children: ReactNode;
}

export function WorkspaceChat({
	chat,
	...layout
}: Omit<WorkspaceLayoutProps, "children"> & {
	chat: ComponentProps<typeof Chat>;
}) {
	return (
		<WorkspaceLayout {...layout}>
			<Chat {...chat} variant="workspace" scrollKey={layout.sessionId} />
		</WorkspaceLayout>
	);
}

// 路由、身份、会话状态和确认计划由调用方管理。
// 品牌、新建会话、目录、导航及账号区域由调用方组合，SessionSidebar 负责会话目录。
export function WorkspaceLayout(props: WorkspaceLayoutProps) {
	const [searchInput, setSearchInput] = useState("");
	const [asideOpen, setAsideOpen] = useState(true);
	return (
		<div className="h-dvh" data-kit-appearance="workspace">
			<Layout
				mobileTitle="工作台"
				sidebarLabel="导航"
				header={(menuToggle) => (
					<AgentHeader
						compact
						agent={props.agent}
						leading={menuToggle}
						actions={
							<button type="button" aria-expanded={asideOpen} onClick={() => setAsideOpen((open) => !open)}>
								资源
							</button>
						}
					/>
				)}
				sidebar={({ closeSidebar, closeButton }) => (
					<aside className="flex min-h-0 w-64 shrink-0 flex-col border-r border-[var(--kit-border-subtle)] bg-[var(--kit-bg-subtle)]">
						<div className="flex min-h-16 shrink-0 items-center gap-3 px-5 py-3">
							<span className="min-w-0 flex-1 truncate font-semibold">托管 Agent</span>
							{closeButton}
						</div>
						<button
							type="button"
							onClick={() => {
								closeSidebar();
								props.onCreate();
							}}
							className="mx-3 mb-1 min-h-10 shrink-0 rounded-[var(--kit-radius-sm)] border border-dashed border-[var(--kit-border)] px-3 text-sm text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:border-[var(--kit-border)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
						>
							新建会话
						</button>
						<SessionSidebar
							groups={
								props.agent
									? [
											{
												id: props.agent.slug,
												name: props.agent.display_name,
												sessions: props.sessions,
												initialized: true,
											},
										]
									: []
							}
							recent={{ sessions: props.sessions, initialized: true }}
							activeId={props.sessionId}
							searchInput={searchInput}
							onSearchInput={setSearchInput}
							onSelect={(session) => {
								closeSidebar();
								props.onSelect(session.session_id);
							}}
						/>
						<nav aria-label="工作台导航" className="shrink-0 px-3 py-1">
							<button
								type="button"
								onClick={() => {
									closeSidebar();
									props.onOpenUsage();
								}}
								className="min-h-10 w-full rounded-[var(--kit-radius-sm)] px-3 py-2 text-left hover:bg-[var(--kit-surface)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]"
							>
								我的用量
							</button>
						</nav>
						{props.account}
					</aside>
				)}
				asideLabel="Agent 资源"
				asideOpen={asideOpen}
				onAsideOpenChange={setAsideOpen}
				aside={({ closeButton }) => (
					<div className="min-h-0 flex-1 overflow-y-auto p-4">
						<div className="flex items-center justify-between gap-2">
							<h2 className="font-medium">Agent 信息</h2>
							{closeButton}
						</div>
						<p className="mt-2 wrap-anywhere">{props.agent?.display_name ?? "选择一个 Agent"}</p>
						{props.agent?.description ? (
							<p className="mt-1 wrap-anywhere text-sm text-[var(--kit-fg-muted)]">{props.agent.description}</p>
						) : null}
						{props.resources}
					</div>
				)}
				dialogs={props.dialogs}
			>
				{props.children}
			</Layout>
		</div>
	);
}
```

## layout.vue

[源文件](../examples/layout.vue)

```vue
<script setup lang="ts">
import { useIsMobile } from "@openagentkit/sdk/hooks-vue";
import type { ChatMessage } from "@openagentkit/sdk/messages";
import type { SessionSummary } from "@openagentkit/sdk/protocol";
import { Chat, Layout, SessionList } from "@openagentpack/kit-chat-ui-vue";
import { ref, watch } from "vue";

defineProps<{
	agentName: string;
	sessions: SessionSummary[];
	sessionId: string | null;
	messages: ChatMessage[];
	canSend: boolean;
	turnRunning?: boolean;
	sending?: boolean;
	// 主动换会话时更新，首次发送获得会话 ID 时沿用当前值。
	draftKey?: number | string;
	onSend: (text: string, skills?: string[]) => Promise<void>;
	onStop: () => void | Promise<void>;
}>();

const emit = defineEmits<{ select: [sessionId: string] }>();
const isMobile = useIsMobile();
const asideOpen = ref(!isMobile.value);
watch(isMobile, (mobile) => {
	asideOpen.value = !mobile;
});

function selectSession(session: SessionSummary, closeSidebar: () => void) {
	emit("select", session.session_id);
	closeSidebar();
}
</script>

<template>
	<div class="h-dvh" data-kit-appearance="workspace">
		<Layout aside-label="Agent 信息" :aside-open="asideOpen" @aside-open-change="asideOpen = $event">
			<template #header="{ menuToggle }">
				<header class="flex shrink-0 items-center gap-3 border-b border-[var(--kit-border)] px-3 py-2">
					<component :is="menuToggle" v-if="menuToggle" />
					<h1 class="min-w-0 flex-1 truncate font-medium">{{ agentName }}</h1>
					<button type="button" :aria-expanded="asideOpen" @click="asideOpen = !asideOpen">Agent 信息</button>
				</header>
			</template>
			<template #sidebar="{ closeSidebar, closeButton }">
				<aside class="flex min-h-0 w-64 shrink-0 flex-col bg-[var(--kit-bg-subtle)]">
					<div class="flex items-center justify-between gap-2 p-3">
						<h2>会话</h2>
						<component :is="closeButton" v-if="closeButton" />
					</div>
					<SessionList
						variant="workspace"
						:sessions="sessions"
						:active-id="sessionId"
						@select="(session) => selectSession(session, closeSidebar)"
					/>
				</aside>
			</template>
			<Chat
				:key="draftKey"
				variant="workspace"
				:scroll-key="sessionId"
				:messages="messages"
				:can-send="canSend && !sending"
				:turn-running="turnRunning"
				:sending="sending"
				:on-send="onSend"
				:on-stop="onStop"
			/>
			<template #aside="{ closeButton }">
				<div class="min-h-0 flex-1 overflow-y-auto p-4">
					<div class="flex items-center justify-between gap-2">
						<h2 class="font-medium">Agent 信息</h2>
						<component :is="closeButton" v-if="closeButton" />
					</div>
					<p class="mt-2 wrap-anywhere">{{ agentName }}</p>
					<slot name="resources" />
				</div>
			</template>
		</Layout>
	</div>
</template>
```

## locale-provider.tsx

[源文件](../examples/locale-provider.tsx)

```tsx
import { KitLocaleProvider, Sender } from "@openagentpack/kit-chat-ui";

// 宿主一处设定组件语言；strings 对单个组件覆盖具体措辞，与语言无关。
export function Composer({ en }: { en: boolean }) {
	return (
		<KitLocaleProvider locale={en ? "en" : "zh-CN"}>
			<Sender strings={en ? undefined : { placeholderPlain: "想聊点什么…" }} />
		</KitLocaleProvider>
	);
}
```

## model-selector.tsx

[源文件](../examples/model-selector.tsx)

```tsx
import { ModelSelector } from "@openagentpack/kit-chat-ui";
import { useState } from "react";

// 受控选择：value 在智能模式与推荐模型里查同一个 id；不传 modes/models 时用内置 MA 目录，
// 文案随 KitLocaleProvider 切换，触发器回显选中项的品牌 mark。
export function ModelSelection({ auto }: { auto: boolean }) {
	const [model, setModel] = useState(auto ? "auto" : "qwen3.8-max");
	return <ModelSelector value={model} onChange={setModel} />;
}
```

## portal-container.tsx

[源文件](../examples/portal-container.tsx)

```tsx
import { Tooltip, useKitPortalContainer } from "@openagentpack/kit-chat-ui";

// 业务侧读取弹层宿主容器：自建弹层可用它对齐组件弹层落点；undefined 表示未配置 Provider（回落 body）。
export function ScopeHint() {
	const container = useKitPortalContainer();
	return (
		<Tooltip content={container ? "弹层挂宿主容器" : "弹层挂 body"}>
			<span>当前弹层落点</span>
		</Tooltip>
	);
}
```

## portal-provider.tsx

[源文件](../examples/portal-provider.tsx)

```tsx
import { KitPortalProvider, Menu, MenuContent, MenuItem, MenuTrigger } from "@openagentpack/kit-chat-ui";

// 无 preflight 的宿主把 reset 作用域罩住弹层落点：弹层挂进带隔离属性的容器而非 body。
export function ScopedMenu({ portalContainer }: { portalContainer: HTMLElement | null }) {
	return (
		<KitPortalProvider container={portalContainer}>
			<Menu>
				<MenuTrigger asChild>
					<button type="button">操作</button>
				</MenuTrigger>
				<MenuContent>
					<MenuItem onSelect={() => {}}>重命名</MenuItem>
				</MenuContent>
			</Menu>
		</KitPortalProvider>
	);
}
```

## prompts-suggestion.tsx

[源文件](../examples/prompts-suggestion.tsx)

```tsx
import {
	Prompts,
	Sender,
	type SenderRef,
	type SenderSelection,
	SkillGlyph,
	Suggestion,
} from "@openagentpack/kit-chat-ui";
import { useRef, useState } from "react";

const promptText: Record<string, string> = {
	summary: "总结当前报告。",
	compare: "比较这两个方案。",
};

export function PromptComposer({ onSend, canSend }: { onSend: (text: string) => Promise<void>; canSend: boolean }) {
	const [draft, setDraft] = useState("");
	const [selection, setSelection] = useState<SenderSelection>({ start: 0, end: 0 });
	const [error, setError] = useState<string | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const sender = useRef<SenderRef>(null);
	const sending = useRef(false);

	const send = async (text: string) => {
		if (!canSend || sending.current || !text.trim()) return;
		sending.current = true;
		setSubmitting(true);
		setError(null);
		try {
			await onSend(text);
			setDraft((current) => (current === text ? "" : current));
		} catch {
			setError("发送失败，已保留草稿。");
		} finally {
			sending.current = false;
			setSubmitting(false);
		}
	};

	return (
		<div className="flex flex-col gap-3" data-kit-appearance="workspace">
			<Prompts
				title="试着问一个问题"
				wrap
				items={[
					{ key: "summary", label: "总结", description: "提取主要内容。" },
					{ key: "compare", label: "比较", description: "分析两个可选方案。" },
				]}
				onItemClick={({ data }) => {
					setDraft(promptText[data.key] ?? "");
					sender.current?.focus();
				}}
			/>
			<Suggestion
				block
				items={[
					{ value: "summary", label: "总结报告", icon: <SkillGlyph className="size-4" /> },
					{ value: "compare", label: "比较方案", icon: <SkillGlyph className="size-4" /> },
				]}
				value={draft}
				caret={selection.end}
				trigger="/"
				onSelect={(_, item, context) => {
					if (!context) return;
					sender.current?.replaceRange(context.start, context.end, promptText[item.value] ?? "");
					sender.current?.focus();
				}}
			>
				{({ onKeyDown, inputProps }) => (
					<Sender
						variant="workspace"
						ref={sender}
						value={draft}
						placeholder="输入 / 选择命令"
						onChange={setDraft}
						onSelectionChange={setSelection}
						onKeyDown={onKeyDown}
						inputProps={inputProps}
						submitDisabled={!canSend || submitting}
						onSubmit={(text) => void send(text)}
						suffix={(_origin, { components }) => <components.SendButton>发送</components.SendButton>}
					/>
				)}
			</Suggestion>
			{error ? <p role="alert">{error}</p> : null}
		</div>
	);
}
```

## reasoning.tsx

[源文件](../examples/reasoning.tsx)

```tsx
import { ReasoningBlock } from "@openagentpack/kit-chat-ui";
import { useState } from "react";

// 实际对话中，每个推理分片的状态来自 Provider。
// 下列操作在同一个组件实例上演示各阶段切换。
export function ReasoningLifecycle() {
	const [status, setStatus] = useState<"streaming" | "done" | "failed" | "interrupted">("done");
	return (
		<div className="flex flex-col gap-3" data-kit-appearance="workspace">
			<fieldset className="flex flex-wrap gap-3">
				<legend className="sr-only">推理阶段操作</legend>
				<button type="button" onClick={() => setStatus("streaming")}>
					开始推理
				</button>
				<button type="button" onClick={() => setStatus("done")}>
					完成
				</button>
				<button type="button" onClick={() => setStatus("interrupted")}>
					中断
				</button>
				<button type="button" onClick={() => setStatus("failed")}>
					失败
				</button>
			</fieldset>
			<ReasoningBlock text="先比较证据，再给出回答。" status={status} />
		</div>
	);
}
```

## workspace-scale.tsx

[源文件](../examples/workspace-scale.tsx)

```tsx
import {
	Sender,
	SenderScaleContext,
	SenderScaledChangeContext,
	useSenderScaleRequest,
} from "@openagentpack/kit-chat-ui";
import { type ReactNode, useState } from "react";

// 自定义输入 dock：宿主读取缩放态请求做附加门控（如附件面板展开时不收缩），
// 经回传上下文拿最终收缩状态，驱动 dock 列宽与回底按钮行和胶囊同步收放。
export function GatedDockSender({ attachmentsOpen }: { attachmentsOpen: boolean }) {
	const [dockScaled, setDockScaled] = useState(false);
	const scaleRequest = useSenderScaleRequest();
	const gated = attachmentsOpen ? false : scaleRequest;

	return (
		<SenderScaledChangeContext.Provider value={setDockScaled}>
			<SenderScaleContext.Provider value={gated}>
				<div
					className={
						dockScaled ? "mx-auto max-w-[var(--kit-sender-compact-width)]" : "mx-auto max-w-[var(--kit-chat-width)]"
					}
				>
					<Sender variant="workspace" scaleOnBlur={gated} />
				</div>
			</SenderScaleContext.Provider>
		</SenderScaledChangeContext.Provider>
	);
}

// React 19.2 起 Context 自身即可作 Provider，等价 <SenderScaleContext.Provider value>。
export function CompactGate({ value, children }: { value: boolean; children: ReactNode }) {
	return <SenderScaleContext value={value}>{children}</SenderScaleContext>;
}

// 回传上下文同样可直接作 Provider，等价 <SenderScaledChangeContext.Provider value>。
export function ReportGate({ report, children }: { report: (scaled: boolean) => void; children: ReactNode }) {
	return <SenderScaledChangeContext value={report}>{children}</SenderScaledChangeContext>;
}

// render-prop 消费端等价 useContext(SenderScaleContext)，保留给旧代码。
export function ScaleBadge({ children }: { children: ReactNode }) {
	return (
		<SenderScaleContext.Consumer>
			{(scaled) => (
				<span hidden={!scaled}>
					输入栏已收起
					{children}
				</span>
			)}
		</SenderScaleContext.Consumer>
	);
}

// 回传上下文的 render-prop 消费端：演示如何拿到上报函数（等价 useContext）。
export function ScaleReset({ children }: { children: ReactNode }) {
	return (
		<SenderScaledChangeContext.Consumer>
			{(reportScaled) => (
				<span>
					{children}
					<button type="button" onClick={() => reportScaled(false)}>
						收起输入栏
					</button>
				</span>
			)}
		</SenderScaledChangeContext.Consumer>
	);
}
```
