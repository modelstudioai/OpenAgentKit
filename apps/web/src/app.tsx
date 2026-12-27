import { useAgentCatalog, useAgentResources } from "@openagentkit/sdk/agents/hooks";
import type { MemberAuthController } from "@openagentkit/sdk/auth";
import type { ChatSnapshot, ChatToolApproval } from "@openagentkit/sdk/chat";
import { type UseChatResult, useComposer } from "@openagentkit/sdk/chat/hooks";
import { useIsMobile } from "@openagentkit/sdk/hooks";
import type { AgentSummary, SessionDetail, SessionSummary, WriteTarget } from "@openagentkit/sdk/protocol";
import { KitError } from "@openagentkit/sdk/protocol";
import { useKitClient } from "@openagentkit/sdk/providers/kit/react";
import { hasClarificationRequest, type PendingSessionAction } from "@openagentkit/sdk/sessions";
import { useSessionInbox } from "@openagentkit/sdk/sessions/hooks";
import { type QuotaExceededDetails, readQuotaExceeded } from "@openagentkit/sdk/usage";
import {
	ArtifactPreviewProvider,
	AsidePanel,
	Chat,
	ConfirmDialog,
	EmptyState,
	ErrorState,
	MessageHeader,
	MessageList,
	MessageListSkeleton,
	message,
	NotificationViewport,
	Prompts,
	ToolApprovalGroup,
	useNotifications,
} from "@openagentpack/kit-chat-ui";
import type { TFunction } from "i18next";
import {
	type ComponentProps,
	type Dispatch,
	type ReactNode,
	type SetStateAction,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { MemberAuthGate, type MemberExperienceProps } from "./features/auth/member-auth-gate.tsx";
import { AsidePanelSections, AsidePanelSkeleton, useAsideSections } from "./features/chat/aside-panel.tsx";
import { stagedAttachmentItems } from "./features/chat/attachment-items.ts";
import { Clarifications } from "./features/chat/clarifications.tsx";
import { ExperienceSender } from "./features/chat/experience-sender.tsx";
import { HtmlPreviewSlot } from "./features/chat/html-preview-panel.tsx";
import { InboxPanel } from "./features/chat/inbox";
import { LocalApproval, LocalToolsButton, useLocalChat } from "./features/chat/local-tools.tsx";
import { PreviewSplit } from "./features/chat/preview-resize-handle.tsx";
import { SkydivePanel } from "./features/chat/skydive-panel";
import { SkySwitch, useSkydiveEntry } from "./features/chat/skydive-switch";
import { isConversationAccessError, useConversationAccess } from "./features/chat/use-conversation-access.ts";
import { useConversationArtifacts } from "./features/chat/use-conversation-artifacts.ts";
import { useDraftAttachments } from "./features/chat/use-draft-attachments.ts";
import { useSteer } from "./features/chat/use-steer.ts";
import { WriteTargetButton } from "./features/chat/write-target-button.tsx";
import { ExperienceLayout } from "./features/layout/experience-layout.tsx";
import { ProcessDisplayProvider, useProcessDisplay } from "./features/layout/process-display.tsx";
import { NewChatView } from "./features/new-chat/new-chat-view.tsx";
import { PlazaView } from "./features/plaza/plaza-view.tsx";
import { QuotaBanner } from "./features/usage/quota-banner.tsx";
import { UsageView } from "./features/usage/usage-view.tsx";
import { AGENT_AVATARS } from "./lib/agent-avatars.ts";
import { type Branding, DEFAULT_BRAND_PRODUCT_NAME } from "./lib/branding.ts";
import {
	createTurnCompletionTracker,
	requestCompletionNotificationPermission,
	showCompletionNotification,
} from "./lib/browser-notifications.ts";
import { directoryView } from "./lib/directory-view.ts";
import { resolveHostCapabilities } from "./lib/host.ts";
import { useListedAgent } from "./lib/listed-agent.ts";
import {
	checkWriteTarget,
	createLocalWorkspace,
	denyAndDraft,
	draftWriteTarget,
	LocalToolsSendError,
	type LocalWorkspace,
} from "./lib/local-tools.ts";
import { toolWaits } from "./lib/process-display.ts";
import { canPreviewSessionArtifact } from "./lib/session-artifacts.ts";
import { useRefreshOnFocus } from "./lib/use-refresh-on-focus.ts";
import { type NavigateFn, useRoute } from "./lib/use-route.ts";
import { type SessionDirectory, useSessionDirectory } from "./lib/use-session-directory.ts";

type ActiveStatus = "running" | "attention" | "failed" | "completed";

/** 会话级破坏性动作确认（AlertDialog 语义，AGENTS.md UI 规范 3）。 */
function SessionActionDialog({
	pending,
	busy,
	onCancel,
	onConfirm,
}: {
	pending: PendingSessionAction | null;
	busy: boolean;
	onCancel: () => void;
	onConfirm: () => void;
}) {
	const { t } = useTranslation("chat");
	if (!pending) return null;
	const archive = pending.action === "archive";
	return (
		<ConfirmDialog
			title={archive ? t("sessionDialog.archiveTitle") : t("sessionDialog.deleteTitle")}
			busy={busy}
			confirmLabel={
				busy
					? t("sessionDialog.processing")
					: pending.plan
						? t("sessionDialog.confirm")
						: t("sessionDialog.refetchPlan")
			}
			body={
				pending.error ??
				(pending.plan
					? [
							archive ? t("sessionDialog.archiveEffect") : t("sessionDialog.deleteEffect"),
							...pending.plan.diff.map(({ resource }) => resource),
							...(busy ? [t("sessionDialog.busyNote")] : []),
						].join("\n\n")
					: t("sessionDialog.planning"))
			}
			onCancel={onCancel}
			onConfirm={onConfirm}
		/>
	);
}

/** 侧栏状态点：打开行用实时相位——运行中（含 stopping）立即出旋转环，不能回退索引：
 * 生成中列表不重取，索引残留发送前的 requires_action/failed 会盖住真实的运行态。
 * 回合收敛后的行等列表重取回正后按索引展示。协议相位在这里映射成中性展示词，
 * 协议词汇不进组件 prop。 */
function deriveActiveStatus({
	phase,
	turnRunning,
}: Pick<UseChatResult, "phase" | "turnRunning">): ActiveStatus | undefined {
	if (phase === "running" || phase === "stopping" || (!phase && turnRunning)) return "running";
	if (phase === "requires_action") return "attention";
	return phase === "failed" ? "failed" : undefined;
}

/** 会话流硬错误（如远端会话不存在）：自动重连期间不算，错误态期间的索引状态不可信。 */
function isSessionUnavailable(chat: Pick<UseChatResult, "streamError" | "connection">): boolean {
	return chat.streamError !== null && chat.connection !== "reconnecting";
}

/** 侧栏状态注入：会话流报错时打开行不再用实时相位，并让该会话行压掉滞留的索引标记；
 * 「刚完成」提示并入 activeStatus 的 completed 值（只属于打开行，切换会话即清）。 */
function sidebarStatus(
	chat: Pick<UseChatResult, "phase" | "turnRunning" | "streamError" | "connection">,
	sessionId: string | null,
	completedSessionId: string | null,
): { activeStatus: ActiveStatus | undefined; staleStatusId: string | null } {
	if (!isSessionUnavailable(chat))
		return {
			activeStatus: deriveActiveStatus(chat) ?? (completedSessionId === sessionId ? "completed" : undefined),
			staleStatusId: null,
		};
	return { activeStatus: undefined, staleStatusId: sessionId };
}

/** 页头标题：会话态用打开会话的标题（索引缺失时回退详情/agent_slug），新会话态用 Agent 展示名。 */
function chatHeaderTitle({
	activeSession,
	sessionDetail,
	sessionId,
	agent,
	t,
}: {
	activeSession: SessionSummary | null;
	sessionDetail: SessionDetail | null;
	sessionId: string | null;
	agent: AgentSummary | null;
	t: TFunction<"chat">;
}): string {
	const opened = activeSession ?? (sessionDetail?.session_id === sessionId ? sessionDetail : null);
	return sessionId
		? opened?.title || opened?.agent_slug || t("untitledSession")
		: (agent?.display_name ?? t("newSession"));
}

/** 新聊天页「发送才进会话」的交接载荷：选中的 Agent、首条消息文本与 /name 技能标记清单。 */
interface PendingFirstMessage {
	agentSlug: string;
	text: string;
	skills?: string[];
	target?: WriteTarget;
}

/** 助手消息头部时间（模型体验稿 HH:mm）；无效或缺失时间返回空串，MessageHeader 不渲染时间位。 */
function headerTime(createdAt: string | undefined): string {
	if (!createdAt) return "";
	const date = new Date(createdAt);
	if (Number.isNaN(date.getTime())) return "";
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

type ChatGate = "loading" | "error" | "delisted" | "empty" | "ready";

/** 只有停留观察的回合从运行收敛到 idle 才记完成；切换会话清掉标记。 */
function useObservedCompletion(input: {
	sessionId: string | null;
	chat: Pick<ChatSnapshot, "phase" | "providerTurn">;
	title: string;
	body: string;
	icon?: string;
}) {
	const { sessionId, chat, title, body, icon } = input;
	const { phase, providerTurn } = chat;
	const [completedSessionId, setCompletedSessionId] = useState<string | null>(null);
	const [observeCompletion] = useState(createTurnCompletionTracker);
	useEffect(() => {
		const { changedSession, completed, shouldNotify } = observeCompletion(sessionId, phase, providerTurn);
		if (changedSession || phase === "running") setCompletedSessionId(null);
		else if (completed) setCompletedSessionId(sessionId);
		if (shouldNotify) {
			showCompletionNotification({
				title,
				body,
				tag: sessionId ?? "kit-chat",
				...(icon ? { icon } : {}),
			});
		}
	}, [observeCompletion, sessionId, phase, providerTurn, title, body, icon]);
	return completedSessionId;
}

/** 目录还在补齐时继续加载；明确失败、下架和空目录分开，避免把旧快照当成「还没有 Agent」。 */
function resolveChatGate(input: {
	waiting: boolean;
	loading: boolean;
	error: string | null;
	count: number;
	agentSlug: string | null;
	hasAgent: boolean;
}): ChatGate {
	if (input.waiting || (input.loading && input.count === 0 && input.agentSlug === null)) return "loading";
	if (input.error && input.count === 0) return "error";
	if (input.hasAgent) return "ready";
	if (input.agentSlug !== null && input.count > 0) return "delisted";
	return "empty";
}

function isSessionReplayLoading(
	sessionId: string | null,
	messageCount: number,
	connection: string,
	unavailable: boolean,
): boolean {
	return sessionId !== null && messageCount === 0 && connection !== "connected" && !unavailable;
}

function chatDirectoryFallback(
	gate: ChatGate,
	shell: Omit<ComponentProps<typeof ExperienceLayout>, "children">,
	copy: {
		error: string | null;
		onRetry: () => void;
		delisted: string;
	},
): ReactNode | null {
	if (gate === "loading")
		return (
			/* 目录未回时给聊天区骨架：与进入会话后的历史回放骨架同形，不再出整页「加载中」。 */
			<ExperienceLayout {...shell}>
				<ChatAreaSkeleton />
			</ExperienceLayout>
		);
	if (gate === "error")
		return (
			<ExperienceLayout {...shell}>
				<div className="p-6">
					<ErrorState message={copy.error ?? ""} onRetry={copy.onRetry} />
				</div>
			</ExperienceLayout>
		);
	if (gate === "delisted")
		return (
			<ExperienceLayout {...shell}>
				<EmptyState title={copy.delisted} />
			</ExperienceLayout>
		);
	return null;
}

/** 目录与历史回放共用消息列表的布局，加载完成时阅读列不跳动。 */
function ChatAreaSkeleton() {
	return (
		<MessageList
			variant="workspace"
			anchorRail
			messages={[]}
			empty={<MessageListSkeleton />}
			autoScroll={false}
			scrollBottomButton={false}
			tailFade={false}
		/>
	);
}

/** 会话不可读（权限被撤销或详情返回 404/403）：整页空态。 */
function sessionAccessFallback(shell: Omit<ComponentProps<typeof ExperienceLayout>, "children">, error: string) {
	return (
		<ExperienceLayout {...shell}>
			<EmptyState title={error} />
		</ExperienceLayout>
	);
}

function useCatalogLoading(agentsLoading: boolean, agentsLoaded: boolean, agentsError: string | null, count: number) {
	// 目录首轮请求尚未发出（query 初始 loading=false）也按加载处理，避免首帧误判「暂无可用 Agent」。
	const [agentsRequested, setAgentsRequested] = useState(false);
	useEffect(() => {
		if (agentsLoading || agentsError || count > 0) setAgentsRequested(true);
	}, [agentsLoading, agentsError, count]);
	// 首轮之外的目录刷新（窗口聚焦等）不再触发整页骨架，已有空/就绪状态保持不变。
	return (agentsLoading && !agentsLoaded) || (!agentsRequested && !agentsError && count === 0);
}
function chatAccessPending(
	shellProps: Omit<ComponentProps<typeof ExperienceLayout>, "children">,
	revoked: boolean,
	detailError: string | null | undefined,
	unavailable: string,
	asideProps: Pick<ComponentProps<typeof ExperienceLayout>, "aside" | "asideOpen" | "asideLabel" | "onAsideOpenChange">,
) {
	if (revoked || detailError)
		return sessionAccessFallback(shellProps, revoked ? unavailable : (detailError ?? unavailable));
	// 权限详情未回：先出会话骨架（与历史回放同形），不再闪整页「加载中」；
	// 资源面板照常挂载（内容走骨架），切会话时右侧不收起再展开。
	return (
		<ExperienceLayout {...shellProps} {...asideProps}>
			<ChatAreaSkeleton />
		</ExperienceLayout>
	);
}
function ChatWelcome({
	sessionLoading,
	agent,
	agentAvatar,
	readOnly,
	suggestedPrompts,
	disabled,
	sendViaComposer,
}: {
	sessionLoading: boolean;
	agent: AgentSummary | null;
	agentAvatar: string | undefined;
	readOnly: boolean;
	suggestedPrompts: string[];
	disabled: boolean;
	sendViaComposer: (text: string) => Promise<boolean>;
}) {
	const { t } = useTranslation("chat");
	if (sessionLoading) return <MessageListSkeleton />;
	if (!agent) return <EmptyState title={t("access.emptyHistory")} />;
	return (
		/* 空态渲染在 MessageList 已居中的阅读列内：此处不再加水平内缩与列宽，
		 * 否则开场白比消息内容多缩进一档，首条消息出现时会横跳。 */
		<div className="flex min-w-0 flex-1 items-center justify-center py-6">
			<div className="w-full min-w-0">
				<EmptyState
					icon={<img src={agentAvatar} alt="" aria-hidden="true" className="size-14 rounded-2xl object-contain" />}
					title={agent.opening_remarks ?? t("emptyChat.chatWith", { name: agent.display_name })}
					hint={readOnly || suggestedPrompts.length === 0 ? undefined : t("emptyChat.hint")}
				/>
				{!readOnly && (
					<Prompts
						className="w-full"
						wrap
						items={suggestedPrompts.map((prompt) => ({
							key: prompt,
							label: prompt,
							disabled: disabled,
						}))}
						onItemClick={({ data }) => void sendViaComposer(data.key)}
						classNames={{ list: "justify-center" }}
					/>
				)}
			</div>
		</div>
	);
}

function chatApprovalGroup(
	chat: UseChatResult,
	readOnly: boolean,
	workspace: LocalWorkspace,
	local: ReturnType<typeof useLocalChat>,
	onDenyAndDraft: (approval: ChatToolApproval) => Promise<void>,
) {
	const waiting = local.state.awaitingConnection || local.state.errorCode === "targetChanged";
	if (readOnly || (!chat.approvals.length && !local.state.pending && !waiting)) return null;
	return (
		<>
			{chat.approvals.length > 0 && (
				<ToolApprovalGroup
					approvals={chat.approvals}
					onDecision={chat.submitApproval}
					onDenyAndDraft={onDenyAndDraft}
					onRefresh={chat.refreshApprovals}
					onStop={() => void local.stop()}
				/>
			)}
			{(local.state.pending || waiting) && (
				<LocalApproval workspace={workspace} state={local.state} stop={local.stop} />
			)}
		</>
	);
}

function chatSessionIds(chat: UseChatResult, canExecute: boolean, id: string | null) {
	const writableSession = canExecute ? id : null;
	const target = chat.phase === "running" && chat.providerTurn?.status === "active" ? chat.providerTurn : null;
	return {
		writableSession,
		liveSession: chat.connection === "connected" ? writableSession : null,
		expectedTurnId: target?.startEventId,
		expectedTurnInputId: target?.inputEventId ?? null,
		expectedTurnBoundary: target?.previousEndEventId,
	};
}
function draftEnabled(sessionId: string | null, canSend: boolean, updatingInbox: boolean) {
	return !updatingInbox && (sessionId === null || canSend);
}
function queueEnabled(
	chat: UseChatResult,
	canExecute: boolean,
	delivering: boolean,
	attachments: number,
	protectedDraft: boolean,
	sessionId: string | null,
) {
	return (
		canExecute &&
		chat.phase === "running" &&
		chat.connection === "connected" &&
		!delivering &&
		!attachments &&
		!protectedDraft &&
		!!sessionId
	);
}
/** 对话视图：组合会话、附件、审批与配额状态；路由态、全局目录与目录动作由 Shell 注入。 */
function ChatView({
	local,
	onSkydiveOpened,
	writeTarget,
	retainProtection,
	setWriteTarget,
	chatProvider,
	navigate,
	agentSlug,
	sessionId,
	directory,
	agents,
	agentsLoading,
	agentsLoaded,
	agentsError,
	reloadAgents,
	attachments,
	draft,
	setDraft,
	pendingFirstMessage,
	onConsumePendingFirstMessage,
	dialogs,
	branding,
	...account
}: {
	local: LocalWorkspace;
	onSkydiveOpened?: () => void;
	writeTarget?: WriteTarget;
	retainProtection: boolean;
	setWriteTarget: (target?: WriteTarget) => void;
	navigate: NavigateFn;
	/** 路由深链的 agent slug（/chat/<slug> 段）与会话 id（末段）；切换即重订阅。 */
	agentSlug: string | null;
	sessionId: string | null;
	directory: SessionDirectory;
	agents: AgentSummary[];
	agentsLoading: boolean;
	/** 目录是否已完成首轮加载（持久的 query 快照，跨视图重挂载不重置）。 */
	agentsLoaded: boolean;
	agentsError: string | null;
	reloadAgents: () => void;
	attachments: ReturnType<typeof useDraftAttachments>;
	draft: string;
	setDraft: Dispatch<SetStateAction<string>>;
	/** 新任务提交后只自动发送一次，草稿由 Shell 持有。 */
	pendingFirstMessage: PendingFirstMessage | null;
	onConsumePendingFirstMessage: () => void;
	/** 目录动作确认弹窗（Shell 持有一份，跨视图共用）。 */
	dialogs: ReactNode;
	branding: Branding;
} & MemberExperienceProps) {
	const client = useKitClient();
	const { mode } = useProcessDisplay();
	const { t } = useTranslation(["chat", "common", "layout"]);
	const host = useMemo(resolveHostCapabilities, []);
	const { sessions, reload: reloadSessions } = directory;
	const [draftScope, setDraftScope] = useState(0);
	// 接口报错统一走右上角通知卡（对齐 bailian-web），不再用页面横幅；配额耗尽（403 quota_exceeded）
	// 例外：它是可恢复的持续状态，保留 QuotaBanner + 禁用输入。
	const { notifications, push, dismiss } = useNotifications();
	// 发送请求在途（含新建会话）：列表尾「发送中…」指示的数据源，回合开始后由 turnRunning 接管。
	// 配额耗尽（403 quota_exceeded）不与普通发送错误混在一起：它要出横幅 + 禁用输入，而不是一行红字
	const [quotaError, setQuotaError] = useState<QuotaExceededDetails | null>(null);
	// 资源面板桌面常驻停靠（默认展开，开合只经页头的面板开关）；移动端为覆盖层，进入页面收起。
	const isMobile = useIsMobile();
	const [asideOpen, setAsideOpen] = useState(!isMobile);
	const { agent: listedAgent, waiting: waitingForAgent } = useListedAgent(
		agents,
		agentSlug,
		agentsLoading,
		reloadAgents,
	);
	const catalogLoading = useCatalogLoading(agentsLoading, agentsLoaded, agentsError, agents.length);
	// 会话访问：详情 / 历史只读 / 权限撤销由 hook 统一裁定；发送与审批只在 canExecute 时可用。
	const {
		chat,
		detail: sessionDetail,
		detailError,
		historyOnly,
		readOnly,
		revoked,
		canExecute,
		readableSessionId,
		reloadDetails,
		refreshAccess,
	} = useConversationAccess({
		client,
		provider: chatProvider,
		sessionId,
		agentPermission: listedAgent?.permission,
		reloadAgents,
		reloadSessions,
	});
	const tools = useLocalChat(local, sessionId, chat, canExecute, () => {
		push({ title: t("chat:localTools.stopFailed") });
	});
	// 历史只读会话（Agent 已不可见）仍可回看消息：不绑定 Agent，只保留会话流。
	const agent = historyOnly ? null : listedAgent;
	// 消息头部头像与新聊天页选择器同源：内置吉祥物按目录顺序轮训分配，缺失回落第 1 张默认形象。
	const agentAvatar = useMemo(() => {
		const index = agent ? agents.findIndex((item) => item.slug === agent.slug) : -1;
		return AGENT_AVATARS[(index >= 0 ? index : 0) % AGENT_AVATARS.length];
	}, [agents, agent]);
	// 切换会话的历史回放与断线重连期间（未 connected 且暂无消息）内容区显示加载态，而不是误显示新会话欢迎页。
	// 重连中保留的旧错误不算硬错误（isSessionUnavailable），否则会退化成欢迎页。
	const sessionLoading = isSessionReplayLoading(
		sessionId,
		chat.messages.length,
		chat.connection,
		isSessionUnavailable(chat),
	);
	const sessionUnavailable = isSessionUnavailable(chat);
	useEffect(
		() => directory.observeChat({ sessionId, phase: chat.phase, failed: sessionUnavailable }),
		[directory.observeChat, sessionId, chat.phase, sessionUnavailable],
	);
	const completedSessionId = useObservedCompletion({
		sessionId,
		chat,
		title: t("notification.completedTitle", { name: agent?.display_name ?? branding.productName }),
		body: t("notification.completedBody"),
		...(branding.logoUrl ? { icon: branding.logoUrl } : {}),
	});
	// 切换已有会话时重置 Sender 的局部选区与候选面板，草稿由 Shell 按目标清理。
	const lastSessionRef = useRef<string | null>(null);
	useEffect(() => {
		if (lastSessionRef.current !== null) setDraftScope((value) => value + 1);
		lastSessionRef.current = sessionId;
	}, [sessionId]);
	const {
		files: stagedFiles,
		pending: pendingFiles,
		failures: failedFiles,
		processing: scanningFiles,
		upload,
		pickFiles,
		remove: removeStagedFile,
		consume: consumeStagedFiles,
	} = attachments;

	// Agent 资源一次拉取两处用：输入框技能选择（面板关闭时也要可用）与资源面板分区。
	const resources = useAgentResources(agent?.slug ?? null);
	const memories = resources?.memory_stores ?? null;
	/** 技能选择清单：仅名称与描述（permission 是工具执行语义，不进选择器）。 */
	const senderSkills = useMemo(
		() =>
			(resources?.skills ?? []).map(({ name, description }) => ({
				name,
				...(description ? { description } : {}),
			})),
		[resources],
	);
	/** MCP 选择清单：与技能同款投影，"/" 候选共用，选中插 @name 意图标记。 */
	const senderMcpServers = useMemo(
		() =>
			(resources?.mcp_servers ?? []).map(({ name, description }) => ({
				name,
				...(description ? { description } : {}),
			})),
		[resources],
	);
	/* 开场示例（去重）：没有示例时不展示「选择下面任一示例…」的引导文案。 */
	const suggestedPrompts = useMemo(() => [...new Set(agent?.suggested_prompts ?? [])], [agent]);
	const activeSession = useMemo(
		() =>
			sessions.find((session) => session.session_id === sessionId) ??
			directory.recent.sessions.find((session) => session.session_id === sessionId) ??
			null,
		[sessions, sessionId, directory.recent.sessions],
	);
	const _headerTitle = chatHeaderTitle({ activeSession, sessionDetail, sessionId, agent, t });

	/** 通知卡文案分层（对齐 bailian-web）：title 固定短文案，服务端业务原因放描述；
	 * internal 是技术噪音（兜底 500），不上屏。 */
	const pushSendError = useCallback(
		(title: string, error: unknown) => {
			push({
				title,
				description:
					error instanceof KitError && error.code !== "internal" && error.message ? error.message : undefined,
			});
		},
		[push],
	);

	/** 发送失败分流：配额耗尽 → QuotaBanner + 禁用输入；其余 → 通知卡。 */
	const handleComposerError = useCallback(
		(error: unknown, target?: WriteTarget) => {
			if (target && error instanceof KitError && error.code === "invalid_request") {
				push({ title: t("writeTarget.unsupported") });
				return;
			}
			if (error instanceof LocalToolsSendError) {
				push({ title: error.message });
				return;
			}
			const exceeded = readQuotaExceeded(error);
			if (exceeded) {
				setQuotaError(exceeded);
				return;
			}
			if (isConversationAccessError(error)) refreshAccess();
			pushSendError(t("errors.sendFailed"), error);
		},
		[push, pushSendError, refreshAccess, t],
	);

	const composer = useComposer({
		client,
		agentSlug: agent?.slug ?? null,
		sessionId,
		files: stagedFiles,
		onAccepted: (ids) => {
			consumeStagedFiles(ids);
			setWriteTarget();
		},
		send: tools.send,
		onSessionCreated: (id, target) => {
			local.prepareFirstSend(id, target);
			// 新会话立刻写进地址（replace）并刷新目录，侧栏分组随之出现。
			if (agent) attachments.continueInChat(agent.slug, id);
			reloadSessions();
		},
	});

	const delivering = composer.pending;
	const review = useRef({ sessionId, draftScope, chat, occupied: false });
	useLayoutEffect(() => {
		review.current = {
			sessionId: canExecute ? sessionId : null,
			draftScope,
			chat,
			occupied: Boolean(
				draft ||
					writeTarget ||
					delivering ||
					scanningFiles ||
					stagedFiles.length ||
					pendingFiles.length ||
					failedFiles.length,
			),
		};
		return () => {
			review.current.sessionId = null;
		};
	});
	function rejectCloudWrite(approval: ChatToolApproval) {
		return denyAndDraft(approval, {
			provider: chatProvider,
			current: () => ({
				...review.current.chat,
				sessionId: review.current.draftScope === draftScope ? review.current.sessionId : null,
				occupied: review.current.occupied,
			}),
			submit: chat.submitApproval,
			notify: (title, variant) => {
				if (variant === "success") message.success({ title });
				else push({ title });
			},
			fill: (text, target) => {
				setWriteTarget(target);
				setDraft(text);
			},
		});
	}
	const sendViaComposer = useCallback(
		async (text: string, skills?: string[], first?: PendingFirstMessage) => {
			if (!canExecute) return false;
			const state = local.controller.getSnapshot();
			const target = first ? first.target : draftWriteTarget(text, state.enabled, writeTarget, retainProtection);
			try {
				checkWriteTarget(target, state);
				void requestCompletionNotificationPermission();
				await composer.send(text.trim(), skills, target);
				directory.refreshStatuses();
				return true;
			} catch (error) {
				handleComposerError(error, target);
				return false;
			}
		},
		[composer.send, directory.refreshStatuses, handleComposerError, canExecute, local, writeTarget, retainProtection],
	);
	const sendDraft = useCallback(
		async (text: string, skills?: string[], first?: PendingFirstMessage) => {
			if (await sendViaComposer(text, skills, first)) setDraft((current) => (current === text ? "" : current));
		},
		[sendViaComposer, setDraft],
	);
	// 首条消息的自动发送信号只消费一次。回执成功后按最新草稿决定是否清空。
	const attemptedFirstMessage = useRef<PendingFirstMessage | null>(null);
	useEffect(() => {
		const pending = pendingFirstMessage;
		if (!pending || attemptedFirstMessage.current === pending) return;
		if (pending.agentSlug !== agentSlug || sessionId !== null || agent === null) return;
		attemptedFirstMessage.current = pending;
		onConsumePendingFirstMessage();
		void sendDraft(pending.text, pending.skills, pending);
	}, [pendingFirstMessage, onConsumePendingFirstMessage, agentSlug, sessionId, agent, sendDraft]);
	const {
		preview,
		artifacts,
		loading: artifactsLoading,
		error: artifactsError,
		retry: retryArtifacts,
		open,
		download,
	} = useConversationArtifacts({
		client,
		sessionId: readableSessionId,
		running: chat.turnRunning,
		delivered: chat.artifacts,
		asideOpen,
		host,
	});
	const openArtifact = useCallback(
		(id: string, contentType?: string) =>
			open(id, contentType).catch((error: unknown) => pushSendError(t("errors.previewFailed"), error)),
		[open, pushSendError, t],
	);
	const downloadArtifact = useCallback(
		(id: string) => download(id).catch((error: unknown) => pushSendError(t("errors.downloadFailed"), error)),
		[download, pushSendError, t],
	);

	// 折叠偏好归工作区持有，切换会话、打开手机弹层时复用，不持久化业务数据。
	const sectionState = useAsideSections();
	const renderAsidePanel = ({ closeButton }: { closeButton: ReactNode }) => (
		<AsidePanel title={t("header.asideTrigger")} closeButton={closeButton} {...sectionState}>
			{!asideOpen ? null : sessionId !== null && !readableSessionId ? (
				<AsidePanelSkeleton />
			) : agent ? (
				<AsidePanelSections
					agent={agent}
					resources={resources}
					memories={memories}
					multiAgent={chat.multiAgent}
					artifacts={artifacts}
					artifactsLoading={artifactsLoading}
					artifactsError={artifactsError}
					onArtifactsRetry={retryArtifacts}
					onArtifactOpen={openArtifact}
					onArtifactDownload={downloadArtifact}
				/>
			) : null}
		</AsidePanel>
	);

	const shellProps = {
		view: "chat" as const,
		navigate,
		directory: directoryView(directory, sessionDetail, readableSessionId, agentSlug),
		agents,
		agentSlug,
		sessionId,
		dialogs,
		branding,
		...account,
	};
	const { writableSession, liveSession, expectedTurnId, expectedTurnBoundary, expectedTurnInputId } = chatSessionIds(
		chat,
		canExecute,
		readableSessionId,
	);
	const queue = useSessionInbox(client, writableSession, chat.turnRunning, {
		expectedTurnId,
		expectedTurnBoundary,
		expectedTurnInputId,
		connected: !!liveSession,
		quotaBlocked: !!quotaError,
		onQuotaExceeded: setQuotaError,
	});
	const { steer, onCollaboration } = useSteer(
		client,
		writableSession,
		sessionDetail,
		reloadDetails,
		() => push({ title: t("inbox.steerSaveFailed") }),
		!!liveSession,
	);
	const gate = resolveChatGate({
		waiting: waitingForAgent,
		loading: catalogLoading,
		error: agentsError,
		count: agents.length,
		agentSlug,
		hasAgent: agent !== null,
	});
	const fallback = chatDirectoryFallback(gate, shellProps, {
		error: agentsError,
		onRetry: reloadAgents,
		delisted: t("layout:errors.agentDelisted"),
	});
	if (sessionId && !readableSessionId)
		return chatAccessPending(shellProps, revoked, detailError, t("access.unavailable"), {
			// 权限详情未回：资源面板照常挂载（内容走骨架），切会话时右侧不收起再展开
			aside: renderAsidePanel,
			asideOpen,
			asideLabel: t("header.asideLabel"),
			onAsideOpenChange: setAsideOpen,
		});
	// 没有可用 Agent：与新建任务页同构（问候 + Sender 都在），仅提示文案不同。
	if (!sessionId && gate === "empty")
		return (
			<ExperienceLayout {...shellProps}>
				<NewChatView
					agents={agents}
					agentsLoading={false}
					agentsLoaded={agentsLoaded}
					agentsError={null}
					reloadAgents={reloadAgents}
					attachments={attachments}
					draft={draft}
					onDraftChange={setDraft}
					onSend={() => undefined}
				/>
			</ExperienceLayout>
		);
	// 无会话时才用目录空态兜底；带会话的历史只读页面继续渲染消息流。
	if (!sessionId && (fallback || agent === null)) return fallback;

	const attachmentItems = stagedAttachmentItems({
		files: stagedFiles,
		failures: failedFiles,
		pending: pendingFiles,
		t,
	});

	const { activeStatus, staleStatusId } = sidebarStatus(chat, sessionId, completedSessionId);
	const canQueue = queueEnabled(chat, canExecute, delivering, attachmentItems.length, !!writeTarget, sessionId);
	async function submitWhileRunning(text: string, delivery: "steer" | "next_turn", skills?: string[]) {
		if (!text.trim() || draftWriteTarget(text, tools.state.enabled, writeTarget, retainProtection)) {
			push({ title: t("writeTarget.unsupported") });
			return;
		}
		if (await queue.submit({ delivery, text, ...(skills?.length ? { skills } : {}) }))
			setDraft((current) => (current === text ? "" : current));
	}
	function delegateVoice(text: string) {
		if (
			stagedFiles.length ||
			pendingFiles.length ||
			failedFiles.length ||
			scanningFiles ||
			writeTarget ||
			quotaError ||
			delivering
		)
			return Promise.resolve(false);
		return sendViaComposer(text);
	}

	function renderSender() {
		const toolsLocked = delivering || chat.turnRunning;
		if (readOnly)
			return (
				<p
					role="status"
					className="px-4 py-3 text-center text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]"
				>
					{t(historyOnly ? "access.historyOnly" : "access.readOnly")}
				</p>
			);
		return (
			<>
				{liveSession && chat.phase === "requires_action" && hasClarificationRequest(chat.messages, chat.threads) && (
					<Clarifications key={`clarifications:${liveSession}`} client={client} sessionId={liveSession} />
				)}
				{liveSession && (
					<SkydivePanel
						key={`skydive:${liveSession}`}
						session={liveSession}
						agent={agent?.display_name ?? agentSlug ?? ""}
						client={client}
						chat={chat}
						local={local}
						queue={queue}
						delegate={delegateVoice}
						onCollaboration={onCollaboration}
						openOnMount={!!onSkydiveOpened}
						onOpened={onSkydiveOpened}
					/>
				)}
				{sessionId && (
					<InboxPanel
						key={`inbox:${sessionId}`}
						queue={queue}
						steerEnabled={!quotaError && steer?.enabled && !steer.pending && !steer.unavailable}
					/>
				)}
				<ExperienceSender
					steer={steer}
					delivery={
						canQueue
							? {
									busy: queue.busy,
									queueBlocked: queue.queueBlocked,
									steerReady: queue.steerReady,
									send: submitWhileRunning,
								}
							: undefined
					}
					key={draftScope}
					localTools={
						<LocalToolsButton
							workspace={local}
							locked={toolsLocked}
							writeProtection={
								<WriteTargetButton
									key={draftScope}
									value={writeTarget}
									preview={draftWriteTarget(draft, tools.state.enabled, writeTarget, retainProtection)}
									onChange={setWriteTarget}
									locked={toolsLocked}
								/>
							}
						/>
					}
					items={attachmentItems}
					skills={senderSkills}
					mcpServers={senderMcpServers}
					turnRunning={chat.turnRunning}
					sending={delivering}
					canSend={draftEnabled(sessionId, chat.canSend, queue.busy)}
					disabled={!canExecute || (!agent && !sessionDetail) || pendingFiles.length > 0 || quotaError !== null}
					processing={scanningFiles}
					onPickFile={(accept) => void pickFiles(accept)}
					onDrop={(files) => void upload(files)}
					onRemove={removeStagedFile}
					value={draft}
					onValueChange={setDraft}
					onSend={sendDraft}
					onStop={() => void tools.stop()}
				/>
			</>
		);
	}

	return (
		<ExperienceLayout
			{...shellProps}
			activeStatus={activeStatus}
			staleStatusId={staleStatusId}
			aside={renderAsidePanel}
			asideOpen={asideOpen}
			asideLabel={t("header.asideLabel")}
			onAsideOpenChange={setAsideOpen}
		>
			{quotaError && (
				<QuotaBanner
					details={quotaError}
					onRecovered={() => setQuotaError(null)}
					onOpenUsage={() => navigate({ view: "usage" })}
				/>
			)}
			<NotificationViewport notifications={notifications} onDismiss={dismiss} />
			{/* 预览分栏：拖过分割线后对话区改显式宽度（向左拖 = 预览加宽），未拖动时两侧 flex-1；
			    夹取对齐稿——对话区最小 354px、上限为窗口宽的 0.72，每次打开预览回到默认比例。
			    移动端预览整屏覆盖，分割线不渲染。 */}
			<div className="flex min-h-0 min-w-0 flex-1">
				<PreviewSplit
					hasPreview={preview.state !== null}
					fullscreen={preview.fullscreen}
					ariaLabel={t("htmlPreview.resize")}
				>
					<Chat
						variant="workspace"
						processDisplay={mode}
						toolWaits={toolWaits(mode, readOnly, chat.messages.at(-1), tools.state)}
						messages={chat.messages}
						multiAgent={chat.multiAgent}
						turnRunning={chat.turnRunning}
						sending={delivering}
						anchorRail
						skills={senderSkills}
						mcpServers={senderMcpServers}
						endorsement={t("endorsement")}
						onStop={tools.stop}
						renderMessageHeader={(message) =>
							message.role === "assistant" ? (
								// 模型体验稿助手头部：智能体头像 + 名称 + HH:mm；反馈与重新生成无数据面，不出按钮。
								<MessageHeader
									avatarUrl={agentAvatar}
									name={agent?.display_name ?? ""}
									time={headerTime(message.createdAt)}
								/>
							) : null
						}
						approvals={chatApprovalGroup(chat, readOnly, local, tools, rejectCloudWrite)}
						scrollKey={sessionId}
						onArtifactOpen={(fileId, contentType) => void openArtifact(fileId, contentType)}
						onArtifactDownload={(id) => void downloadArtifact(id)}
						onCopy={async (text) => {
							if (!(await host.copyText?.(text))) throw new Error(t("errors.copyFailed"));
						}}
						sender={renderSender()}
						empty={
							<ChatWelcome
								sessionLoading={sessionLoading}
								agent={agent}
								agentAvatar={agentAvatar}
								readOnly={readOnly}
								suggestedPrompts={suggestedPrompts}
								disabled={quotaError !== null || scanningFiles}
								sendViaComposer={sendViaComposer}
							/>
						}
					/>
				</PreviewSplit>
				{/* 资源面板收起时头部让出槽位给 Layout 悬浮面板开关（桌面停靠态），避免叠压关闭按钮。 */}
				<HtmlPreviewSlot controller={preview} reserveAsideToggleSpace={!asideOpen} />
			</div>
		</ExperienceLayout>
	);
}

/** 查询参数路由与统一外壳：全局目录（含目录动作确认弹窗）在壳层持有，侧栏与聊天页共用同一次列表请求。 */
function Shell({ branding, ...account }: MemberExperienceProps & { branding: Branding }) {
	const { view, agentSlug, sessionId, navigate } = useRoute();
	const client = useKitClient();
	const local = useMemo(() => createLocalWorkspace(client), [client]);
	const localEnabled = useSyncExternalStore(local.controller.subscribe, () => local.controller.getSnapshot().enabled);
	useLayoutEffect(() => local.listen(), [local]);
	const { t } = useTranslation("chat");
	const { notifications, dismiss } = useNotifications();
	const {
		agents,
		loading: agentsLoading,
		loaded: agentsLoaded,
		error: agentsError,
		reload: reloadAgents,
	} = useAgentCatalog();
	useRefreshOnFocus(reloadAgents);
	const directory = useSessionDirectory((id, action) => {
		message.success({
			title: t(action === "archive" ? "sessionDialog.archiveSuccess" : "sessionDialog.deleteSuccess"),
		});
		// 归档/删除的正是当前打开会话时：清空地址回到新会话态，聊天页随路由重置。
		if (id === sessionId) navigate({ view: "chat", session: null }, { replace: true });
	});
	const skydive = useSkydiveEntry(sessionId, navigate, directory.reload);
	const sessionFeedback = (
		<>
			<SkySwitch agents={agents} enter={skydive.enter} />
			<SessionActionDialog
				busy={directory.actions.busy}
				pending={directory.actions.pending}
				onCancel={directory.actions.cancel}
				onConfirm={() => void directory.actions.confirm()}
			/>
		</>
	);
	const [draft, setDraft] = useState("");
	const [retainProtection, setRetainProtection] = useState(false);
	const hasDraft = Boolean(draft.trim());
	useLayoutEffect(() => {
		if (!hasDraft || localEnabled) setRetainProtection(hasDraft && localEnabled);
	}, [hasDraft, localEnabled]);
	const [writeTarget, setWriteTarget] = useState<WriteTarget>();
	const [pendingFirstMessage, setPendingFirstMessage] = useState<PendingFirstMessage | null>(null);
	const consumeFirstMessage = useCallback(() => setPendingFirstMessage(null), []);
	const leaveDraft = useCallback(() => {
		local.disconnect();
		setWriteTarget(undefined);
		setDraft("");
		consumeFirstMessage();
	}, [consumeFirstMessage, local]);
	const draftAgentSlug = view === "chat" ? (agentSlug ?? agents[0]?.slug ?? null) : null;
	const attachments = useDraftAttachments({ view, agentSlug: draftAgentSlug, sessionId }, navigate, leaveDraft);
	useLayoutEffect(() => local.controller.select(sessionId ?? undefined), [local, sessionId]);
	if (view === "chat")
		return (
			<>
				<ChatView
					local={local}
					onSkydiveOpened={skydive.onOpened}
					writeTarget={writeTarget}
					retainProtection={retainProtection}
					setWriteTarget={setWriteTarget}
					navigate={navigate}
					branding={branding}
					{...account}
					agentSlug={agentSlug}
					sessionId={sessionId}
					directory={directory}
					agents={agents}
					agentsLoading={agentsLoading}
					agentsLoaded={agentsLoaded}
					agentsError={agentsError}
					reloadAgents={reloadAgents}
					attachments={attachments}
					draft={draft}
					setDraft={setDraft}
					pendingFirstMessage={pendingFirstMessage}
					onConsumePendingFirstMessage={consumeFirstMessage}
					dialogs={sessionFeedback}
				/>
				<NotificationViewport notifications={notifications} onDismiss={dismiss} />
			</>
		);
	return (
		<ExperienceLayout
			branding={branding}
			view={view}
			navigate={navigate}
			directory={directory}
			agents={agents}
			agentSlug={agentSlug}
			sessionId={sessionId}
			dialogs={sessionFeedback}
			{...account}
		>
			{view === "usage" ? (
				<UsageView navigate={navigate} />
			) : view === "new" ? (
				/* 新任务页的首条消息与附件一起交给对应的聊天草稿。 */
				<NewChatView
					local={local}
					writeProtection={
						<WriteTargetButton
							value={writeTarget}
							preview={draftWriteTarget(draft, localEnabled, writeTarget, retainProtection)}
							onChange={setWriteTarget}
						/>
					}
					agents={agents}
					agentsLoading={agentsLoading}
					agentsLoaded={agentsLoaded}
					agentsError={agentsError}
					reloadAgents={reloadAgents}
					attachments={attachments}
					draft={draft}
					onDraftChange={setDraft}
					onSend={(agentSlug, text, skills) => {
						const target = draftWriteTarget(
							text,
							local.controller.getSnapshot().enabled,
							writeTarget,
							retainProtection,
						);
						setPendingFirstMessage({ agentSlug, text, skills, target });
						attachments.continueInChat(agentSlug, null);
					}}
				/>
			) : (
				<PlazaView navigate={navigate} />
			)}
			<NotificationViewport notifications={notifications} onDismiss={dismiss} />
		</ExperienceLayout>
	);
}

export function App({
	controller,
	branding,
	baseUrl,
}: {
	baseUrl: string;
	controller: MemberAuthController;
	branding: Branding;
}) {
	useEffect(() => {
		document.title = branding.productName.trim() || DEFAULT_BRAND_PRODUCT_NAME;
	}, [branding.productName]);
	return (
		<ArtifactPreviewProvider canPreview={(filename, type) => canPreviewSessionArtifact(filename, type, true)}>
			<MemberAuthGate controller={controller}>
				{(account) => (
					<ProcessDisplayProvider
						key={JSON.stringify([baseUrl, account.member?.member_id])}
						baseUrl={baseUrl}
						memberId={account.member?.member_id}
					>
						<Shell branding={branding} {...account} />
					</ProcessDisplayProvider>
				)}
			</MemberAuthGate>
		</ArtifactPreviewProvider>
	);
}
