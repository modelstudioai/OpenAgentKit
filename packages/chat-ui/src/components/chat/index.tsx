import type { ChatMultiAgent } from "@openagentkit/sdk/chat";
import type { ChatMessage } from "@openagentkit/sdk/messages";
import { skillInputTokens } from "@openagentkit/sdk/protocol";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ActionsFeedbackValue } from "../actions/index.tsx";
import { ArrowDownIcon } from "../icons/index.tsx";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { MessageList, type MessageListRef } from "../message-list/index.tsx";
import {
	Sender,
	type SenderMcpServer,
	type SenderRef,
	SenderScaleContext,
	SenderScaledChangeContext,
	type SenderSelection,
	type SenderSkill,
	SkillGlyph,
} from "../sender/index.tsx";
import { Suggestion } from "../suggestion/index.tsx";
import chatStrings, { type ChatStrings } from "./strings.ts";

/** workspace 变体的水平内缩（桌面 10px，设计稿 68:22854 聊天列）；锚点栏足两个回合时右侧与消息区
 * 同留 md:pr-12 刻度位，让审批提示、输入区与消息列共用同一居中基准（否则列中心差 12px，
 * 输入框和消息不对齐）。 */
function workspacePad(variant: "default" | "workspace", hasAnchors: boolean): string {
	return variant === "workspace" ? `px-4 md:px-2.5${hasAnchors ? " md:pr-12" : ""}` : "";
}

/** 对话组合（模型体验稿形态）：MessageList 负责列表与滚动；workspace 下输入 dock 上移压尾
 * （topFade 白渐隐 + dock 顶行回底按钮），Sender 缩放态随滚动离底切换。 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: dock 组合的分支与视觉状态一一对应，拆分会打散渲染内聚
export function Chat({
	messages,
	variant = "default",
	turnRunning = false,
	sending = false,
	canSend = true,
	composerDisabled = false,
	approvals,
	showApprovalStatus = true,
	onSend,
	onStop,
	onArtifactDownload,
	onArtifactOpen,
	onCopy,
	empty,
	scrollKey,
	sender,
	multiAgent,
	anchorRail = false,
	virtualize = true,
	skills,
	mcpServers,
	renderMessageHeader,
	onRegenerate,
	messageFeedback,
	onFeedbackChange,
	endorsement,
	strings: stringsOverride,
}: {
	messages: ChatMessage[];
	/** workspace 将消息、输入与审批对齐到居中阅读列；默认保留原有布局。 */
	variant?: "default" | "workspace";
	turnRunning?: boolean;
	/** 发送请求在途（含新建会话）：乐观气泡出现前列表尾显示「发送中…」指示，回合开始后归「生成中…」。 */
	sending?: boolean;
	canSend?: boolean;
	/** 禁止编辑和发送（如配额耗尽），生成中的停止按钮仍可用。 */
	composerDisabled?: boolean;
	/** 主 Agent 当前待办审批卡；内嵌到消息流末尾，输入区上方只留精简等待提示。 */
	approvals?: ReactNode;
	/** 授权卡属于待连接等其它等待状态时，隐藏输入区的通用审批提示。 */
	showApprovalStatus?: boolean;
	/** useChat 返回的多 Agent 视图；子 Agent 以消息流内嵌卡呈现，卡片状态来自该快照。 */
	multiAgent?: ChatMultiAgent;
	onSend?: (text: string, skills?: string[]) => void | Promise<void>;
	onStop?: () => void | Promise<void>;
	onArtifactDownload?: (fileId: string) => void;
	/** 产物卡主操作（点名称打开预览）；与 onArtifactDownload 并列，缺一该入口不渲染。 */
	onArtifactOpen?: (fileId: string, contentType?: string) => void;
	/** 由宿主提供复制能力；省略时使用浏览器剪贴板。 */
	onCopy?: (text: string) => void | Promise<void>;
	/** 无消息时的占位内容（开场白/示例问题）；输入框始终可用 */
	empty?: ReactNode;
	/** 切换会话时让消息列表重新跟随到底部，输入框保持挂载。 */
	scrollKey?: string | null;
	/** 替换默认输入框（接入附件、快捷指令等）；提供后输入框状态与回调由调用方控制。 */
	sender?: ReactNode;
	/** 当前 Agent 已绑定技能；透传 Sender（"/" 弹层与标记 pill）与 MessageList（气泡 chip 还原）。 */
	skills?: SenderSkill[];
	/** 当前会话可识别 MCP 服务；透传 Sender（@ 标记投影）与 MessageList（用户气泡 @name chip 还原）。 */
	mcpServers?: SenderMcpServer[];
	/** 助手消息头部（模型体验稿：头像 + 名称 + 时间）；透传 MessageList，省略时操作行回落显示时间。 */
	renderMessageHeader?: (message: ChatMessage) => ReactNode;
	/** 重新生成回调（按消息）；透传 MessageList，提供时助手操作条出现重新生成按钮。 */
	onRegenerate?: (message: ChatMessage) => void;
	/** 反馈当前值（受控，按消息读取）。 */
	messageFeedback?: (message: ChatMessage) => ActionsFeedbackValue;
	/** 反馈变更回调（按消息）；提供时助手操作条出现赞/踩，重复点击取消。 */
	onFeedbackChange?: (message: ChatMessage, value: ActionsFeedbackValue) => void;
	/** 输入 dock 底部的 AI 生成免责声明（模型体验稿 endorsement）；省略不渲染。 */
	endorsement?: ReactNode;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<ChatStrings>;
	/** 在主会话消息区右缘显示回合锚点栏（Qoder 形态）。 */
	anchorRail?: boolean;
	/** 长列表分窗渲染开关，透传 MessageList；false 时长会话也整体渲染。 */
	virtualize?: boolean;
}) {
	const strings = resolveStrings(chatStrings, useKitLocale(), stringsOverride);
	const [draft, setDraft] = useState("");
	const [selection, setSelection] = useState<SenderSelection>({ start: 0, end: 0 });
	const senderRef = useRef<SenderRef>(null);
	const listRef = useRef<MessageListRef>(null);
	const dockRef = useRef<HTMLDivElement>(null);
	// dock 状态（模型体验稿接线）：贴底显隐驱动 dock 顶行回底按钮；缩放态请求经 context 传给 Sender。
	const [dockAtBottom, setDockAtBottom] = useState(true);
	const [scaleOnBlur, setScaleOnBlur] = useState(false);
	// 缩放态生效结果（Sender 回传）：列宽跟最终态而非滚动请求——点击紧凑胶囊聚焦展开时，
	// 滚动仍离底（请求仍 true），但列宽必须随展开恢复正常列宽（模型体验稿同款）。
	const [dockScaled, setDockScaled] = useState(false);
	// dock 高度变化（缩放态切换/审批提示/免责声明出现）反馈给 MessageList 补偿 scrollTop：
	// 贴底跟底、离底保持阅读位置，缩放过渡期间逐帧补偿不产生可见跳动。
	useEffect(() => {
		const dock = dockRef.current;
		if (!dock || typeof ResizeObserver === "undefined") return;
		let previous = dock.getBoundingClientRect().height;
		const observer = new ResizeObserver(() => {
			const next = dock.getBoundingClientRect().height;
			const delta = next - previous;
			previous = next;
			if (delta !== 0) listRef.current?.dockResized(delta);
		});
		observer.observe(dock);
		return () => observer.disconnect();
	}, []);
	// 助手尚未返回首帧（没有流式中的助手消息）时在列表尾部显示等待指示。
	const awaitingFirstFrame =
		turnRunning &&
		!messages.some((m) => m.role === "assistant" && (m.status === "streaming" || m.status === "pending"));
	// 锚点栏不足两个回合不渲染（回合数 = 用户消息数，与 MessageList 的 deriveAnchorTurns 同口径）；
	// dock 与消息列共用同一居中基准，右侧刻度位 pr-12 必须同开同撤，否则列中心错位 12px。
	const anchorTurnCount = useMemo(
		() => messages.reduce((count, message) => (message.role === "user" ? count + 1 : count), 0),
		[messages],
	);
	const hasAnchors = anchorRail && anchorTurnCount >= 2;
	const contentWidth = variant === "workspace" ? "mx-auto w-full min-w-0 max-w-[var(--kit-chat-width)]" : "contents";
	const skillNames = useMemo(() => skills?.map((skill) => skill.name) ?? [], [skills]);
	const mcpNames = useMemo(() => mcpServers?.map((server) => server.name) ?? [], [mcpServers]);
	const skillItems = useMemo(
		() =>
			(skills ?? []).map((skill) => ({
				label: skill.name,
				value: skill.name,
				...(skill.description ? { description: skill.description } : {}),
				icon: <SkillGlyph className="size-4 shrink-0 text-[var(--kit-accent)]" />,
			})),
		[skills],
	);
	const defaultSender = (
		<Suggestion
			block
			items={skillItems}
			value={draft}
			caret={selection.end}
			trigger={skills?.length ? "/" : undefined}
			filter={(item, query) => {
				const inserted = skillInputTokens(draft, skillNames);
				return item.value.toLowerCase().startsWith(query.toLowerCase()) && !inserted.includes(item.value);
			}}
			onSelect={(_, item, context) => {
				if (!context) return;
				const end = draft[context.end] === " " ? context.end + 1 : context.end;
				senderRef.current?.replaceRange(context.start, end, `/${item.value} `);
			}}
		>
			{({ onKeyDown, inputProps }) => (
				<Sender
					ref={senderRef}
					variant={variant}
					value={draft}
					onChange={setDraft}
					onSelectionChange={setSelection}
					loading={turnRunning}
					disabled={composerDisabled}
					submitDisabled={!canSend}
					skills={skills}
					mcpServers={mcpServers}
					onKeyDown={onKeyDown}
					inputProps={inputProps}
					onSubmit={(text, derived) => {
						void Promise.resolve(onSend?.(text.trim(), derived)).then(
							() => setDraft((current) => (current === text ? "" : current)),
							() => undefined,
						);
					}}
					onCancel={() => void onStop?.()}
				/>
			)}
		</Suggestion>
	);
	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col">
			<section className="flex min-h-0 min-w-0 flex-1 flex-col">
				<MessageList
					messages={messages}
					variant={variant}
					onArtifactDownload={onArtifactDownload}
					onArtifactOpen={onArtifactOpen}
					onCopy={onCopy}
					empty={empty}
					scrollKey={scrollKey}
					pending={(awaitingFirstFrame || sending) && !approvals}
					pendingLabel={sending && !turnRunning ? strings.sending : undefined}
					approvals={approvals}
					anchorRail={anchorRail}
					virtualize={virtualize}
					multiAgent={multiAgent}
					skills={skillNames}
					mcpServers={mcpNames}
					renderMessageHeader={renderMessageHeader}
					onRegenerate={onRegenerate}
					messageFeedback={messageFeedback}
					onFeedbackChange={onFeedbackChange}
					ref={listRef}
					// workspace 回底按钮挪到 dock 顶行、压尾交给 dock 白渐变，内置浮层与模糊淡出都关闭。
					scrollBottomButton={variant !== "workspace"}
					tailFade={variant !== "workspace"}
					onAtBottomChange={variant === "workspace" ? setDockAtBottom : undefined}
					onScaleOnBlurChange={variant === "workspace" ? setScaleOnBlur : undefined}
				/>
				{variant === "workspace" ? (
					/* 输入 dock（模型体验稿 inputDock）：上移 48px 压住消息尾部，白色压尾渐变替代 dock
					 * 自身背景（透明段从输入框顶边往上 48px 渐变）；dock 顶行为回底按钮行。dock 空白
					 * 区域 pointer-events 穿透回消息区，输入本体在内容列恢复响应。 */
					<SenderScaleContext.Provider value={scaleOnBlur}>
						<SenderScaledChangeContext.Provider value={setDockScaled}>
							<div
								ref={dockRef}
								className={`pointer-events-none relative z-20 mt-[calc(-1*var(--kit-dock-overlap))] shrink-0 ${workspacePad(variant, hasAnchors)}`}
							>
								<div
									aria-hidden="true"
									className="pointer-events-none absolute inset-x-0 bottom-0 top-[calc(var(--kit-dock-slot)-var(--kit-dock-fade))] bg-[linear-gradient(to_bottom,transparent,var(--kit-bg)_var(--kit-dock-fade))]"
								/>
								{/* 缩放态整列收窄（模型体验稿）：回底按钮行、输入胶囊、免责声明同列收放；
							回底按钮在行内居中（产品指定，不贴右缘），380ms 与 Sender 高度过渡同参数合成一段动效。 */}
								<div
									className={`pointer-events-auto relative mx-auto flex w-full min-w-0 ${
										dockScaled ? "max-w-[var(--kit-sender-compact-width)]" : "max-w-[var(--kit-chat-width)]"
									} flex-col items-center gap-2 pb-[max(var(--kit-space-2),env(safe-area-inset-bottom))] transition-[max-width] duration-[var(--kit-duration-scale)] ease-[var(--kit-ease-out)]`}
								>
									{approvals && showApprovalStatus ? (
										<p className="flex w-full items-center gap-1.5 pb-1 text-[length:var(--kit-text-label)] text-[var(--kit-warning-fg)]">
											{/* 呼吸点与 StatusIndicator badge 的活跃形态一致。 */}
											<span
												aria-hidden="true"
												className="h-1.5 w-1.5 shrink-0 rounded-full bg-current motion-safe:animate-pulse"
											/>
											{strings.awaitingApproval}
										</p>
									) : null}
									<div className="flex h-[var(--kit-dock-slot)] w-full items-center justify-center">
										{!dockAtBottom && messages.length > 0 ? (
											<button
												type="button"
												aria-label={strings.backToBottom}
												title={strings.backToBottom}
												// mousedown 不取焦：点击按钮不改变编辑区焦点（模型体验稿 preventFocus 同款）。
												onMouseDown={(event) => event.preventDefault()}
												onClick={() => listRef.current?.scrollToBottom()}
												className="grid size-9 shrink-0 place-items-center rounded-full border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg-muted)] shadow-[var(--kit-shadow)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] active:scale-90 motion-reduce:transition-none"
											>
												<ArrowDownIcon className="size-4" />
											</button>
										) : null}
									</div>
									{sender ?? defaultSender}
									{endorsement ? (
										<p className="text-center text-[length:var(--kit-text-meta)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]">
											{endorsement}
										</p>
									) : null}
								</div>
							</div>
						</SenderScaledChangeContext.Provider>
					</SenderScaleContext.Provider>
				) : (
					<>
						{approvals && showApprovalStatus ? (
							<div className="shrink-0 px-3">
								<div className={contentWidth}>
									<p className="flex items-center gap-1.5 pb-2 text-[length:var(--kit-text-label)] text-[var(--kit-warning-fg)]">
										<span
											aria-hidden="true"
											className="h-1.5 w-1.5 shrink-0 rounded-full bg-current motion-safe:animate-pulse"
										/>
										{strings.awaitingApproval}
									</p>
								</div>
							</div>
						) : null}
						<div className="shrink-0 border-t border-[var(--kit-border-subtle)] px-3 pb-[max(var(--kit-space-3),env(safe-area-inset-bottom))] pt-3">
							<div className={contentWidth}>{sender ?? defaultSender}</div>
						</div>
					</>
				)}
			</section>
		</div>
	);
}
