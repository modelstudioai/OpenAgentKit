import { useAgentCatalog, useAgentResources } from "@openagentkit/sdk/agents/hooks";
import type { MemberAuthController } from "@openagentkit/sdk/auth";
import { useChat, useComposer } from "@openagentkit/sdk/chat/hooks";
import { useArtifactActions, useAttachments } from "@openagentkit/sdk/files/hooks";
import { useIsMobile } from "@openagentkit/sdk/hooks";
import type { AgentSummary, ArtifactDescriptor, SessionDetail, SessionSummary } from "@openagentkit/sdk/protocol";
import { useKitClient } from "@openagentkit/sdk/providers/kit/react";
import type { PendingSessionAction } from "@openagentkit/sdk/sessions";
import { useSessionDetails } from "@openagentkit/sdk/sessions/hooks";
import { type QuotaExceededDetails, readQuotaExceeded } from "@openagentkit/sdk/usage";
import {
	type AttachmentItem,
	Chat,
	ConfirmDialog,
	EmptyState,
	ErrorState,
	MessageHeader,
	MessageListSkeleton,
	Prompts,
	ToolApprovalGroup,
} from "@openagentpack/kit-chat-ui";
import type { TFunction } from "i18next";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { MemberAuthGate, type MemberExperienceProps } from "./features/auth/member-auth-gate.tsx";
import { AsidePanelSections } from "./features/chat/aside-panel.tsx";
import { ExperienceSender } from "./features/chat/experience-sender.tsx";
import { ExperienceLayout } from "./features/layout/experience-layout.tsx";
import { NewChatView } from "./features/new-chat/new-chat-view.tsx";
import { PlazaView } from "./features/plaza/plaza-view.tsx";
import { QuotaBanner } from "./features/usage/quota-banner.tsx";
import { UsageView } from "./features/usage/usage-view.tsx";
import { AGENT_AVATARS } from "./lib/agent-avatars.ts";
import { type Branding, DEFAULT_BRAND_PRODUCT_NAME } from "./lib/branding.ts";
import { requestCompletionNotificationPermission, showCompletionNotification } from "./lib/browser-notifications.ts";
import { createArtifactHost, resolveHostCapabilities } from "./lib/host.ts";
import { createArtifactPoller, loadSessionArtifacts, mergeArtifacts } from "./lib/session-artifacts.ts";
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
							...pending.plan.diff.map((item) => `${item.resource} → ${item.action}`),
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
}: Pick<ReturnType<typeof useChat>, "phase" | "turnRunning">): ActiveStatus | undefined {
	if (phase === "running" || phase === "stopping" || (!phase && turnRunning)) return "running";
	if (phase === "requires_action") return "attention";
	return phase === "failed" ? "failed" : undefined;
}

/** 会话流硬错误（如远端会话不存在）：自动重连期间不算，错误态期间的索引状态不可信。 */
function isSessionUnavailable(chat: Pick<ReturnType<typeof useChat>, "streamError" | "connection">): boolean {
	return chat.streamError !== null && chat.connection !== "reconnecting";
}

/** 侧栏状态注入：会话流报错时打开行不再用实时相位，并让该会话行压掉滞留的索引标记；
 * 「刚完成」提示并入 activeStatus 的 completed 值（只属于打开行，切换会话即清）。 */
function sidebarStatus(
	chat: Pick<ReturnType<typeof useChat>, "phase" | "turnRunning" | "streamError" | "connection">,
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

/** 输入框附件行投影：暂存（含扫描态）/失败/上传中三类来源统一成 AttachmentItem。 */
function stagedAttachmentItems({
	files,
	failures,
	pending,
	t,
}: Pick<ReturnType<typeof useAttachments>, "files" | "failures" | "pending"> & {
	t: TFunction<"chat">;
}): AttachmentItem[] {
	return [
		...files.map((file) => ({
			uid: file.file_id,
			name: file.filename,
			size: file.size,
			status: file.timedOut ? ("error" as const) : ("done" as const),
			description: file.available ? undefined : file.timedOut ? t("attachment.scanTimeout") : t("attachment.scanning"),
		})),
		...failures.map((file) => ({
			uid: file.uid,
			name: file.name,
			size: file.size,
			status: "error" as const,
			description: file.message,
		})),
		...pending.map((file) => ({ uid: file.uid, name: file.name, size: file.size, status: "uploading" as const })),
	];
}

/** 新聊天页「发送才进会话」的交接载荷：选中的 Agent 与首条消息文本。 */
interface PendingFirstMessage {
	agentSlug: string;
	text: string;
}

/** 助手消息头部时间（模型体验稿 HH:mm）；无效或缺失时间返回空串，MessageHeader 不渲染时间位。 */
function headerTime(createdAt: string | undefined): string {
	if (!createdAt) return "";
	const date = new Date(createdAt);
	if (Number.isNaN(date.getTime())) return "";
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 对话视图：组合会话、附件、审批与配额状态；路由态、全局目录与目录动作由 Shell 注入。 */
function ChatView({
	chatProvider,
	navigate,
	agentSlug,
	sessionId,
	directory,
	agents,
	agentsLoading,
	agentsError,
	reloadAgents,
	pendingFirstMessage,
	onConsumePendingFirstMessage,
	dialogs,
	branding,
	...account
}: {
	navigate: NavigateFn;
	/** 路由深链的 agent slug（?agent=）与会话 id（?session=）；切换即重订阅。 */
	agentSlug: string | null;
	sessionId: string | null;
	directory: SessionDirectory;
	agents: AgentSummary[];
	agentsLoading: boolean;
	agentsError: string | null;
	reloadAgents: () => void;
	/** 新聊天页发送时记下的首条消息；进聊天页自动发送一次后由回调消费清空。 */
	pendingFirstMessage: PendingFirstMessage | null;
	onConsumePendingFirstMessage: () => void;
	/** 目录动作确认弹窗（Shell 持有一份，跨视图共用）。 */
	dialogs: ReactNode;
	branding: Branding;
} & MemberExperienceProps) {
	const client = useKitClient();
	const { t } = useTranslation(["chat", "common"]);
	const host = useMemo(resolveHostCapabilities, []);
	const { sessions, reload: reloadSessions } = directory;
	const [draftScope, setDraftScope] = useState(0);
	const [sendError, setSendError] = useState<string | null>(null);
	// 发送请求在途（含新建会话）：列表尾「发送中…」指示的数据源，回合开始后由 turnRunning 接管。
	// 配额耗尽（403 quota_exceeded）不与普通发送错误混在一起：它要出横幅 + 禁用输入，而不是一行红字
	const [quotaError, setQuotaError] = useState<QuotaExceededDetails | null>(null);
	// 资源面板桌面常驻停靠（默认展开，开合只经页头的面板开关）；移动端为覆盖层，进入页面收起。
	const isMobile = useIsMobile();
	const [asideOpen, setAsideOpen] = useState(!isMobile);
	const chat = useChat({ sessionId, provider: chatProvider });
	const agent = useMemo(() => agents.find((a) => a.slug === agentSlug) ?? agents[0] ?? null, [agents, agentSlug]);
	// 消息头部头像与新聊天页选择器同源：内置吉祥物按目录顺序轮训分配，缺失回落第 1 张默认形象。
	const agentAvatar = useMemo(() => {
		const index = agent ? agents.findIndex((item) => item.slug === agent.slug) : -1;
		return AGENT_AVATARS[(index >= 0 ? index : 0) % AGENT_AVATARS.length];
	}, [agents, agent]);
	// 切换会话的历史回放与断线重连期间（未 connected 且暂无消息）内容区显示加载态，而不是误显示新会话欢迎页。
	// 重连中保留的旧错误不算硬错误（isSessionUnavailable），否则会退化成欢迎页。
	const sessionLoading =
		sessionId !== null && chat.messages.length === 0 && chat.connection !== "connected" && !isSessionUnavailable(chat);
	const { data: sessionDetail = null } = useSessionDetails({
		client,
		sessionId,
		setMessageFiles: chat.setMessageFiles,
	});
	const sessionUnavailable = isSessionUnavailable(chat);
	useEffect(
		() => directory.observeChat({ sessionId, phase: chat.phase, failed: sessionUnavailable }),
		[directory.observeChat, sessionId, chat.phase, sessionUnavailable],
	);
	// 回合收敛瞬间在打开行点亮「已完成」标记，点击侧栏任意行即消失（纯前端：索引终态只有 idle，
	// 没有完成语义）。只有停留观察的回合才收得到完成事件；跨会话切换的快照拼接不构成迁移。
	const [completedSessionId, setCompletedSessionId] = useState<string | null>(null);
	const lastPhaseRef = useRef<{ sessionId: string | null; phase: string }>({ sessionId: null, phase: "idle" });
	useEffect(() => {
		const prev = lastPhaseRef.current;
		lastPhaseRef.current = { sessionId, phase: chat.phase };
		// 切换会话即清完成标记：标记只属于停留观察的那一轮。
		if (prev.sessionId !== sessionId) {
			setCompletedSessionId(null);
			return;
		}
		if (chat.phase === "running") setCompletedSessionId(null);
		else if (chat.phase === "idle" && (prev.phase === "running" || prev.phase === "requires_action")) {
			setCompletedSessionId(sessionId);
			// 与侧栏「已完成」共用同一相位收敛判定：HTTP 成功/断流、用户停止和失败都不算完成。
			showCompletionNotification({
				title: t("notification.completedTitle", { name: agent?.display_name ?? branding.productName }),
				body: t("notification.completedBody"),
				tag: sessionId ?? "kit-chat",
				...(branding.logoUrl ? { icon: branding.logoUrl } : {}),
			});
		}
	}, [sessionId, chat.phase, t, agent, branding]);
	// 会话切换或回到新会话态时重置输入框草稿；首次建会话（null→id）不清，发送失败后草稿仍可重试。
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
		remove: removeStagedFile,
		consume: consumeStagedFiles,
	} = useAttachments({ client });
	const pickAndUpload = useCallback(
		async (options?: { accept?: string }) => {
			const files = await host.pickFiles?.({ multiple: true, accept: options?.accept });
			if (files?.length) await upload(files);
		},
		[host, upload],
	);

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
	const activeSession = useMemo(
		() =>
			sessions.find((session) => session.session_id === sessionId) ??
			directory.recent.sessions.find((session) => session.session_id === sessionId) ??
			null,
		[sessions, sessionId, directory.recent.sessions],
	);
	const _headerTitle = chatHeaderTitle({ activeSession, sessionDetail, sessionId, agent, t });

	/** 发送失败分流：配额耗尽 → 横幅 + 禁用输入；其余 → 原有 sendError 文案。 */
	const handleComposerError = useCallback(
		(error: unknown) => {
			const exceeded = readQuotaExceeded(error);
			if (exceeded) {
				setQuotaError(exceeded);
				setSendError(null);
				return;
			}
			setSendError(t("errors.sendFailed", { message: error instanceof Error ? error.message : String(error) }));
		},
		[t],
	);

	const composer = useComposer({
		client,
		agentSlug: agent?.slug ?? null,
		sessionId,
		files: stagedFiles,
		onAccepted: consumeStagedFiles,
		send: chat.send,
		onSessionCreated: (id) => {
			// 新会话立刻写进地址（replace）并刷新目录，侧栏分组随之出现。
			navigate({ view: "chat", session: id }, { replace: true });
			reloadSessions();
		},
	});

	const delivering = composer.pending;
	const sendViaComposer = useCallback(
		async (text: string, skills?: string[]) => {
			// 在发送这一用户手势内申请权限；浏览器不支持或已拒绝时静默跳过。
			void requestCompletionNotificationPermission();
			try {
				await composer.send(text, skills);
				directory.refreshStatuses();
				return true;
			} catch (error) {
				handleComposerError(error);
				return false;
			}
		},
		[composer.send, directory.refreshStatuses, handleComposerError],
	);
	// 新聊天页「发送才进会话」：进聊天页时若带着首条消息，先消费再自动发送，重渲染不会重复触发。
	useEffect(() => {
		const pending = pendingFirstMessage;
		if (!pending || pending.agentSlug !== agentSlug || sessionId !== null || agent === null) return;
		onConsumePendingFirstMessage();
		void sendViaComposer(pending.text);
	}, [pendingFirstMessage, onConsumePendingFirstMessage, agentSlug, sessionId, agent, sendViaComposer]);
	const artifactHost = useMemo(() => createArtifactHost(host), [host]);
	// Files API 补历史会话产物；事件里的 artifact 仍由 Chat 投影提供。
	const [remoteArtifacts, setRemoteArtifacts] = useState<ArtifactDescriptor[]>([]);
	const [artifactVersion, setArtifactVersion] = useState(0);
	const artifactsSession = useRef<string | null>(null);
	const artifactPoller = useMemo(() => createArtifactPoller(() => setArtifactVersion((value) => value + 1)), []);
	// 沙箱产物不进事件流：执行期间按间隔补取，回合收尾再补一次，面板才能跟上生成节奏。
	useEffect(() => {
		// 收尾判定只能由 effect 本体做：写在 cleanup 里会先 stop 掉轮询器，wasRunning 恒为 false，
		// 回合结束的补取就丢了（E2E「只在 Files 目录出现的产物」就是这么抓出来的）。
		if (chat.turnRunning && sessionId) {
			artifactPoller.start();
			return;
		}
		const wasRunning = artifactPoller.running;
		artifactPoller.stop();
		if (wasRunning && sessionId) setArtifactVersion((value) => value + 1);
	}, [artifactPoller, chat.turnRunning, sessionId]);
	useEffect(() => () => artifactPoller.stop(), [artifactPoller]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: artifactVersion 是回合结束后的显式刷新触发器
	useEffect(() => {
		if (!sessionId) {
			artifactsSession.current = null;
			setRemoteArtifacts([]);
			return;
		}
		if (artifactsSession.current !== sessionId) {
			artifactsSession.current = sessionId;
			setRemoteArtifacts([]);
		}
		let active = true;
		const controller = new AbortController();
		loadSessionArtifacts(client, sessionId, controller.signal)
			.then((files) => {
				if (active) setRemoteArtifacts(files);
			})
			.catch(() => undefined);
		return () => {
			active = false;
			controller.abort();
		};
	}, [client, sessionId, artifactVersion]);
	const artifacts = useMemo(() => mergeArtifacts(remoteArtifacts, chat.artifacts), [remoteArtifacts, chat.artifacts]);
	const artifactActions = useArtifactActions({
		client,
		host: artifactHost,
		sessionId: sessionId ?? undefined,
		artifacts,
	});
	const openArtifact = useCallback(
		(id: string, contentType?: string) =>
			artifactActions
				.open(id, contentType)
				.catch((error: unknown) => setSendError(error instanceof Error ? error.message : t("errors.previewFailed"))),
		[artifactActions.open, t],
	);
	const downloadArtifact = useCallback(
		(id: string) =>
			artifactActions
				.download(id)
				.catch((error: unknown) => setSendError(error instanceof Error ? error.message : t("errors.downloadFailed"))),
		[artifactActions.download, t],
	);

	/** 资源面板：桌面为内容区容器内的圆角卡片右列（Layout 提供卡片壳与右上常驻开关，标题行
	 * 不注入关闭按钮），移动端保留全屏覆盖层标题行。间距/圆角/字号对齐设计稿 68:28061：
	 * 卡内边距 16、分区内边距 12/8，分区间 12px 间隔 + 左右内缩 4px 的 1px 虚线分隔
	 * （稿内 gap 12 + 9px divider）、面板标题 16/500、分区标题 14/500、行文本 13/20。分区
	 * （Agent 信息 / 记忆库 / 会话产物）用
	 * details + .kit-collapse 折叠，默认展开；「会话产物」消费 chat.artifacts 紧凑文件行，
	 * 点击预览、行尾按钮直接下载（与消息内 ArtifactCard 同一取数链路），无产物时保留空态占位；
	 * skills/MCP 需数据面支持（另行立项），不先上占位。 */
	const renderAsidePanel = ({ closeButton }: { closeButton: ReactNode }) => (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex min-h-14 shrink-0 items-center gap-2 border-b border-[var(--kit-border-subtle)] px-4 md:mt-4 md:min-h-8 md:border-b-0">
				<span className="min-w-0 flex-1 truncate text-[length:var(--kit-text-heading)] font-medium">
					{t("header.asideTrigger")}
				</span>
				{closeButton}
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 md:pb-4 md:pt-3">
				{agent ? (
					<AsidePanelSections
						agent={agent}
						resources={resources}
						memories={memories}
						multiAgent={chat.multiAgent}
						artifacts={artifacts}
						onArtifactOpen={(fileId, contentType) => void openArtifact(fileId, contentType)}
						onArtifactDownload={(fileId) => void downloadArtifact(fileId)}
					/>
				) : null}
			</div>
		</div>
	);

	const shellProps = {
		view: "chat" as const,
		navigate,
		directory,
		agents,
		agentSlug,
		sessionId,
		dialogs,
		branding,
		...account,
	};
	if (agentsLoading)
		return (
			<ExperienceLayout {...shellProps}>
				<EmptyState title={t("common:loading")} loading />
			</ExperienceLayout>
		);
	if (agentsError)
		return (
			<ExperienceLayout {...shellProps}>
				<div className="p-6">
					<ErrorState message={agentsError} onRetry={reloadAgents} />
				</div>
			</ExperienceLayout>
		);
	if (!agent)
		return (
			<ExperienceLayout {...shellProps}>
				<EmptyState title={t("noAgents.title")} hint={t("noAgents.hint")} />
			</ExperienceLayout>
		);

	const attachmentItems = stagedAttachmentItems({
		files: stagedFiles,
		failures: failedFiles,
		pending: pendingFiles,
		t,
	});

	const { activeStatus, staleStatusId } = sidebarStatus(chat, sessionId, completedSessionId);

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
			{sendError ? (
				// 紧凑可关闭横幅：发送/下载/重命名等一次性失败提示不该是常驻大卡（对照 QuotaBanner 形态）。
				<div
					role="alert"
					className="mx-4 mt-3 flex min-w-0 shrink-0 items-start gap-2.5 rounded-[var(--kit-radius)] border border-[var(--kit-danger)]/40 bg-[var(--kit-surface)] p-3 text-[length:var(--kit-text-caption)] leading-relaxed [overflow-wrap:anywhere]"
				>
					<svg
						aria-hidden="true"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.5"
						strokeLinecap="round"
						className="mt-0.5 size-4 shrink-0 text-[var(--kit-danger)]"
					>
						<circle cx="12" cy="12" r="9" />
						<path d="M12 7v6m0 4h.01" />
					</svg>
					<p className="min-w-0 flex-1 text-[var(--kit-danger)]">{sendError}</p>
					<button
						type="button"
						aria-label={t("header.closeError")}
						onClick={() => setSendError(null)}
						className="grid size-6 shrink-0 place-items-center rounded-[var(--kit-radius-xs)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-nav-active)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
					>
						<svg
							aria-hidden="true"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							strokeLinecap="round"
							className="size-3.5"
						>
							<path d="M6 6l12 12M18 6L6 18" />
						</svg>
					</button>
				</div>
			) : null}
			<Chat
				variant="workspace"
				messages={chat.messages}
				multiAgent={chat.multiAgent}
				turnRunning={chat.turnRunning}
				sending={delivering}
				anchorRail
				skills={senderSkills}
				onStop={chat.stop}
				renderMessageHeader={(message) =>
					message.role === "assistant" ? (
						// 模型体验稿助手头部：智能体头像 + 名称 + HH:mm；反馈与重新生成无数据面，不出按钮。
						<MessageHeader avatarUrl={agentAvatar} name={agent.display_name} time={headerTime(message.createdAt)} />
					) : null
				}
				approvals={
					chat.approvals.length > 0 ? (
						<ToolApprovalGroup
							approvals={chat.approvals}
							onDecision={chat.submitApproval}
							onRefresh={chat.refreshApprovals}
							onStop={() => void chat.stop()}
						/>
					) : null
				}
				scrollKey={sessionId}
				onArtifactOpen={(fileId, contentType) => void openArtifact(fileId, contentType)}
				onArtifactDownload={(id) => void downloadArtifact(id)}
				onCopy={async (text) => {
					if (!(await host.copyText?.(text))) throw new Error(t("errors.copyFailed"));
				}}
				sender={
					<ExperienceSender
						key={draftScope}
						items={attachmentItems}
						skills={senderSkills}
						mcpServers={senderMcpServers}
						turnRunning={chat.turnRunning}
						canSend={sessionId === null || chat.canSend}
						disabled={agent === null || pendingFiles.length > 0 || quotaError !== null}
						processing={scanningFiles}
						onPickFile={(accept) => void pickAndUpload(accept ? { accept } : undefined)}
						onDrop={(files) => void upload(files)}
						onRemove={removeStagedFile}
						onSend={sendViaComposer}
						onStop={() => void chat.stop()}
					/>
				}
				empty={
					sessionLoading ? (
						<MessageListSkeleton />
					) : (
						/* 空态渲染在 MessageList 已居中的 48rem 阅读列内：此处不再加水平内缩与列宽，
						 * 否则开场白比消息内容多缩进一档，首条消息出现时会横跳。 */
						<div className="flex min-w-0 flex-1 items-center justify-center py-6">
							<div className="w-full min-w-0">
								<EmptyState
									title={agent.opening_remarks ?? t("emptyChat.chatWith", { name: agent.display_name })}
									hint={t("emptyChat.hint")}
								/>
								<Prompts
									className="w-full"
									wrap
									items={[...new Set(agent.suggested_prompts)].map((prompt) => ({
										key: prompt,
										label: prompt,
										disabled: quotaError !== null || scanningFiles,
									}))}
									onItemClick={({ data }) => void sendViaComposer(data.key)}
									classNames={{ list: "justify-center" }}
								/>
							</div>
						</div>
					)
				}
			/>
		</ExperienceLayout>
	);
}

/** 查询参数路由与统一外壳：全局目录（含目录动作确认弹窗）在壳层持有，侧栏与聊天页共用同一次列表请求。 */
function Shell({ branding, ...account }: MemberExperienceProps & { branding: Branding }) {
	const { view, agentSlug, sessionId, navigate } = useRoute();
	const { agents, loading: agentsLoading, error: agentsError, reload: reloadAgents } = useAgentCatalog();
	const directory = useSessionDirectory({
		activeSessionId: sessionId,
		// 归档/删除的正是当前打开会话时：清空地址回到新会话态，聊天页随路由重置。
		onActiveExecuted: () => navigate({ view: "chat", session: null }, { replace: true }),
	});
	const sessionDialog = (
		<SessionActionDialog
			busy={directory.actions.busy}
			pending={directory.actions.pending}
			onCancel={directory.actions.cancel}
			onConfirm={() => void directory.actions.confirm()}
		/>
	);
	const [pendingFirstMessage, setPendingFirstMessage] = useState<PendingFirstMessage | null>(null);
	if (view === "chat")
		return (
			<ChatView
				navigate={navigate}
				branding={branding}
				{...account}
				agentSlug={agentSlug}
				sessionId={sessionId}
				directory={directory}
				agents={agents}
				agentsLoading={agentsLoading}
				agentsError={agentsError}
				reloadAgents={reloadAgents}
				pendingFirstMessage={pendingFirstMessage}
				onConsumePendingFirstMessage={() => setPendingFirstMessage(null)}
				dialogs={sessionDialog}
			/>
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
			dialogs={sessionDialog}
			{...account}
		>
			{view === "usage" ? (
				<UsageView navigate={navigate} />
			) : view === "new" ? (
				/* 新任务页：问候 + 选择器 + Sender（设计稿 23-7992）；发送才建会话，消息经 Shell 交给 ChatView。 */
				<NewChatView
					agents={agents}
					agentsLoading={agentsLoading}
					agentsError={agentsError}
					reloadAgents={reloadAgents}
					onSend={(agentSlug, text) => {
						setPendingFirstMessage({ agentSlug, text });
						navigate({ view: "chat", agent: agentSlug, session: null });
					}}
				/>
			) : (
				<PlazaView navigate={navigate} />
			)}
		</ExperienceLayout>
	);
}

export function App({ controller, branding }: { controller: MemberAuthController; branding: Branding }) {
	useEffect(() => {
		document.title = branding.productName.trim() || DEFAULT_BRAND_PRODUCT_NAME;
		const scheme = resolveHostCapabilities().preferredColorScheme?.();
		if (scheme === "dark") document.documentElement.dataset.kitTheme = scheme;
	}, [branding.productName]);
	return (
		<MemberAuthGate controller={controller}>{(account) => <Shell branding={branding} {...account} />}</MemberAuthGate>
	);
}
