<script setup lang="ts">
import { useAgentCatalog, useAgentResources } from "@openagentkit/sdk/agents/hooks-vue";
import type { ChatToolApproval } from "@openagentkit/sdk/chat";
import { useComposer } from "@openagentkit/sdk/chat/hooks-vue";
import { useArtifactActions, useAttachments } from "@openagentkit/sdk/files/hooks-vue";
import { useIsMobile } from "@openagentkit/sdk/hooks-vue";
import {
	KitError,
	type MemberView,
	type SessionSummary,
	SessionSummarySchema,
	type ToolApprovalDecision,
	type WriteTarget,
} from "@openagentkit/sdk/protocol";
import type { ChatProvider } from "@openagentkit/sdk/providers";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { hasClarificationRequest, type SessionAction } from "@openagentkit/sdk/sessions";
import { useSessionDirectory, useSessionSearch } from "@openagentkit/sdk/sessions/hooks-vue";
import { type QuotaExceededDetails, readQuotaExceeded } from "@openagentkit/sdk/usage";
import {
	type AttachmentItem,
	Chat,
	ConfirmDialog,
	EmptyState,
	ErrorState,
	Layout,
	Menu,
	MenuContent,
	MenuItem,
	MenuTrigger,
	MessageListSkeleton,
	Prompts,
	SessionSearchDialog,
	type SessionSearchItem,
	SessionSidebar,
	type SessionSidebarGroup,
	type SessionSidebarPage,
	type SessionSidebarSection,
	ToastViewport,
	ToolApprovalGroup,
	ToolIcon,
	useToasts,
} from "@openagentpack/kit-chat-ui-vue";
import { computed, defineComponent, nextTick, onScopeDispose, ref, shallowRef, type VNode, watch } from "vue";
import { AGENT_AVATARS } from "../../../../web/src/lib/agent-avatars.ts";
import { useTranslation } from "../../i18n/index.ts";
import { resolveSessionLoadError } from "../../i18n/server-error.ts";
import { formatBeijingTime } from "../../lib/beijing-time.ts";
import type { Branding } from "../../lib/branding.ts";
import {
	createTurnCompletionTracker,
	requestCompletionNotificationPermission,
	showCompletionNotification,
} from "../../lib/browser-notifications.ts";
import { createArtifactHost, resolveHostCapabilities } from "../../lib/host.ts";
import {
	checkWriteTarget,
	createLocalWorkspace,
	denyAndDraft,
	draftWriteTarget,
	LocalToolsSendError,
	localToolWaiting,
} from "../../lib/local-tools.ts";
import { type ProcessDisplay, processDisplays, processPreference, toolWaits } from "../../lib/process-display.ts";
import { createSessionArtifacts } from "../../lib/session-artifacts.ts";
import { getSessionView } from "../../lib/session-view.ts";
import { useRoute } from "../../lib/use-route.ts";
import LanguageSwitcher from "../auth/language-switcher.vue";
import MemberAccount from "../auth/member-account.vue";
import AsidePanel from "../chat/aside-panel.vue";
import Clarifications from "../chat/clarifications.vue";
import ExperienceSender from "../chat/experience-sender.vue";
import LocalApproval from "../chat/local-approval.vue";
import LocalPermission from "../chat/local-permission.vue";
import LocalToolsButton from "../chat/local-tools-button.vue";
import { useConversationAccess } from "../chat/use-conversation-access.ts";
import NewChatView from "../new-chat/new-chat-view.vue";
import PlazaView from "../plaza/plaza-view.vue";
import QuotaBanner from "../usage/quota-banner.vue";
import UsageView from "../usage/usage-view.vue";

const props = defineProps<{
	member: MemberView | null;
	baseUrl?: string;
	onSecurity?: () => void;
	client: KitClient;
	chatProvider: ChatProvider;
	branding: Branding;
}>();

const emit = defineEmits<{ logout: [] }>();
const { t } = useTranslation(["workspace", "auth", "layout", "chat"]);
const { t: tLayout } = useTranslation("layout");
const preference = computed(() => processPreference(props.baseUrl ?? "", props.member?.member_id));
const processDisplay = ref(preference.value.read());
watch(preference, (current) => {
	processDisplay.value = current.read();
});

function selectProcessDisplay(mode: ProcessDisplay) {
	processDisplay.value = mode;
	preference.value.write(mode);
}

/** 把 Layout 通过 header 插槽交给业务页头的 VNode 挂载到模板内。 */
const VNodeHost = defineComponent({
	name: "VNodeHost",
	props: { node: { type: Object as () => VNode | null, default: null } },
	setup(props) {
		return () => props.node;
	},
});
const { view, agentSlug, sessionId, navigate } = useRoute();
const local = createLocalWorkspace(props.client);
const tools = shallowRef(local.controller.getSnapshot());
const localPaused = computed(() => tools.value.errorCode === "targetChanged");
onScopeDispose(
	local.controller.subscribe(() => {
		tools.value = local.controller.getSnapshot();
	}),
);
onScopeDispose(local.listen());
const goToUsage = () => navigate({ view: "usage" });
const { toasts, push, dismiss } = useToasts();

const directory = useSessionDirectory({
	client: props.client,
	// 归档/删除的正是当前打开会话时：清空地址回到新会话态，聊天页随路由重置。
	onExecuted: (id, action) => {
		push({
			variant: "success",
			title: t(action === "archive" ? "chat:sessionDialog.archiveSuccess" : "chat:sessionDialog.deleteSuccess"),
		});
		if (id === sessionId.value) navigate({ view: "chat", session: null }, { replace: true });
	},
});
const agents = useAgentCatalog({ client: props.client });
/** 新聊天页欢迎语的产品名（拍板稿 v4：欢迎使用 {{name}}）。 */
const search = ref("");
const selectedAgent = ref("");
const selectedFrom = ref<{ sessionId: string; section: SessionSidebarSection } | null>(null);
const editing = ref<{ id: string; section: SessionSidebarSection } | null>(null);
const actionError = ref<string | null>(null);
/** 会话行操作菜单的触发按钮：弹窗取消后焦点必须回到它。 */
const actionTrigger = ref<HTMLElement | null>(null);
const sendError = ref<string | null>(null);
const quotaError = ref<QuotaExceededDetails | null>(null);
const completedSessionId = ref<string | null>(null);
const brandLogoFailed = ref(false);
// 防抖、游标分页和取消由 SDK 处理，检索覆盖尚未加载的历史会话。
const searchResults = useSessionSearch(search, { client: props.client });
const { chat, sessionDetail, detailError, historyOnly, revoked, readableSessionId, refreshAccess } =
	useConversationAccess({
		client: props.client,
		provider: () => props.chatProvider,
		sessionId,
		reloadDirectory: () => {
			agents.reload();
			void directory.reload();
			if (search.value.trim()) searchResults.retry();
		},
	});

const currentAgent = computed(() => {
	if (historyOnly.value) return null;
	const slug = agentSlug.value ?? selectedAgent.value;
	return slug ? (agents.agents.value.find((agent) => agent.slug === slug) ?? null) : (agents.agents.value[0] ?? null);
});
const readOnly = computed(
	() =>
		historyOnly.value ||
		(sessionId.value ? sessionDetail.value?.permission === "read" : currentAgent.value?.permission === "read"),
);
const sessionView = computed(() =>
	getSessionView(chat.snapshot.value, sessionId.value, !readOnly.value && !revoked.value, sessionDetail.value),
);
const activeSession = computed(() => {
	if (!sessionId.value) return null;
	for (const group of directory.snapshot.value.groups) {
		const found = group.sessions.find((session) => session.session_id === sessionId.value);
		if (found) return found;
	}
	return directory.snapshot.value.recent.sessions.find((session) => session.session_id === sessionId.value) ?? null;
});
const headerTitle = computed(() => {
	if (!sessionId.value) return currentAgent.value?.display_name ?? t("chat:newSession");
	const opened = activeSession.value ?? sessionDetail.value;
	return opened?.title || opened?.agent_slug || t("chat:untitledSession");
});
const mobileTitle = computed(() => {
	if (view.value === "plaza") return t("layout:views.plaza");
	if (view.value === "usage") return t("layout:views.usage");
	if (view.value === "chat") return headerTitle.value;
	return currentAgent.value?.display_name ?? props.branding.productName;
});
const sessionUnavailable = computed(() => revoked.value || sessionView.value.unavailable);
/** 侧栏打开行实时状态：流式/审批/失败优先，刚完成标记只属于当前停留的会话。 */
const activeStatus = computed(() => {
	if (sessionUnavailable.value) return undefined;
	const phase = chat.phase.value;
	if (phase === "running" || phase === "stopping" || (!phase && chat.turnRunning.value)) return "running";
	if (phase === "requires_action") return "attention";
	if (phase === "failed") return "failed";
	if (completedSessionId.value === sessionId.value) return "completed";
	return undefined;
});
/** 会话流硬错误期间，索引里的状态不可信：压掉该行滞留状态，避免把错误显示成运行中。 */
const staleStatusId = computed(() => (sessionUnavailable.value ? sessionId.value : null));
watch(
	[sessionId, chat.phase, sessionUnavailable],
	([id, phase, failed]) => directory.observeChat({ sessionId: id, phase, failed }),
	{ immediate: true },
);
watch(
	[sessionId, activeStatus],
	// currentExecuting 只认回合中相位（completed 是纯前端提示、failed 时索引已由 observeChat 重取），
	// 误判会借「打开行索引非 running」一直轮询。
	([id, status], _previous, onCleanup) =>
		onCleanup(directory.watchStatuses(id, status === "running" || status === "attention")),
	{ immediate: true },
);
function distrustSessions(sessions: SessionSummary[]): SessionSummary[] {
	const stale = staleStatusId.value;
	if (!stale) return sessions;
	return sessions.map((session) =>
		session.session_id === stale
			? { ...session, status: session.status === "archived" ? session.status : undefined }
			: session,
	);
}
/**
 * 后端会话检索：防抖、游标分页与取消都归 useSessionSearch（与 React 同一控制器）。
 * 目录每页只取 10 条且分组按需展开，只做本地过滤会搜不到未加载的历史会话。
 */
const searchOpen = ref(false);
/** 空查询回退目录最近会话（打开即有列表），输入后切后端检索；两者分页状态随来源切换。 */
const hasQuery = computed(() => search.value.trim().length > 0);
function toSearchItem(session: SessionSummary) {
	return {
		id: session.session_id,
		title: session.title || session.agent_slug,
		meta: agentName(session.agent_slug),
		date: formatBeijingTime(session.last_event_at ?? session.created_at).slice(0, 10),
	};
}
/** 防抖未落地时折叠成 loading 且不展示上一轮结果；行映射沿用目录口径清洗，时间列按展示时区格式化。 */
const searchItems = computed<SessionSearchItem[]>(() => {
	if (!searchOpen.value) return [];
	if (!hasQuery.value) return distrustSessions(directory.snapshot.value.recent.sessions).map(toSearchItem);
	const state = searchResults.snapshot.value;
	if (state.pending) return [];
	return distrustSessions(state.sessions).map(toSearchItem);
});
const searchView = computed(() => {
	const recent = directory.snapshot.value.recent;
	if (!hasQuery.value)
		return {
			loading: recent.loading,
			loadingMore: recent.loadingMore,
			hasMore: recent.hasMore,
			error: resolveSessionLoadError(recent.error, tLayout),
			retry: () => recent.retry(),
			loadMore: () => recent.loadMore(),
		};
	const state = searchResults.snapshot.value;
	return {
		loading: state.pending || state.loading,
		loadingMore: state.pending ? false : state.loadingMore,
		hasMore: state.pending ? false : state.hasMore,
		error: resolveSessionLoadError(state.error, tLayout),
		retry: () => searchResults.retry(),
		loadMore: () => searchResults.loadMore(),
	};
});
/** 检索弹窗确认：按会话 id 找回协议对象后走目录选中；关闭侧栏在模板槽位作用域内处理。 */
function onSearchSelect(item: SessionSearchItem) {
	const pool = hasQuery.value ? searchResults.snapshot.value.sessions : directory.snapshot.value.recent.sessions;
	const session = pool.find((row) => row.session_id === item.id);
	if (session) select(session, hasQuery.value ? "groups" : "recent");
}

const observeCompletion = createTurnCompletionTracker();
watch(
	[sessionId, chat.phase, chat.providerTurn],
	([id, phase, providerTurn]) => {
		const { changedSession, completed, shouldNotify } = observeCompletion(id, phase, providerTurn);
		if (changedSession || phase === "running") completedSessionId.value = null;
		else if (completed) completedSessionId.value = id;
		if (shouldNotify) {
			showCompletionNotification({
				title: t("chat:notification.completedTitle", {
					name: currentAgent.value?.display_name ?? props.branding.productName,
				}),
				body: t("chat:notification.completedBody"),
				tag: id ?? "kit-chat",
				...(props.branding.logoUrl ? { icon: props.branding.logoUrl } : {}),
			});
		}
	},
	{ immediate: true },
);
watch(
	() => props.branding.logoUrl,
	() => (brandLogoFailed.value = false),
);
const isMobile = useIsMobile();
const asideOpen = ref(!isMobile.value);
const collapsedAsideSections = ref<string[]>([]);
watch(isMobile, (mobile) => {
	asideOpen.value = !mobile;
});

const attachments = useAttachments({ client: props.client });
const draft = ref("");
const writeTarget = shallowRef<WriteTarget>();
const retainProtection = ref(false);
watch([() => !!draft.value.trim(), () => tools.value.enabled], ([hasDraft, enabled]) => {
	if (!hasDraft || enabled) retainProtection.value = hasDraft && enabled;
});
const preview = computed(() =>
	draftWriteTarget(draft.value, tools.value.enabled, writeTarget.value, retainProtection.value),
);
const draftScope = ref(0);
type PendingFirstMessage = { agent: string; text: string; target?: WriteTarget };
const pendingFirstMessage = shallowRef<PendingFirstMessage | null>(null);
const stagedFiles = computed(() => attachments.snapshot.value.files);
const failedFiles = computed(() => attachments.snapshot.value.failures);
const pendingFiles = computed(() => attachments.snapshot.value.pending);
const processingFiles = attachments.processing;
const attachmentItems = computed<AttachmentItem[]>(() => [
	...stagedFiles.value.map((file) => ({
		uid: file.file_id,
		name: file.filename,
		size: file.size,
		status: file.timedOut ? ("error" as const) : ("done" as const),
		description: file.available
			? undefined
			: file.timedOut
				? t("chat:attachment.scanTimeout")
				: t("chat:attachment.scanning"),
	})),
	...failedFiles.value.map((file) => ({
		uid: file.uid,
		name: file.name,
		size: file.size,
		status: "error" as const,
		description: file.message,
	})),
	...pendingFiles.value.map((file) => ({
		uid: file.uid,
		name: file.name,
		size: file.size,
		status: "uploading" as const,
	})),
]);

const currentAgentSlug = computed(() => currentAgent.value?.slug ?? null);
const agentResources = useAgentResources(currentAgentSlug, { client: props.client });
const resources = computed(() => agentResources.resources.value);
/** 输入选择器与消息气泡共用同一份技能清单：气泡按名称把 /skill 还原成 chip。 */
const senderSkills = computed(() =>
	(resources.value?.skills ?? []).map(({ name, description }) => ({
		name,
		...(description ? { description } : {}),
	})),
);
/** MCP 选择清单：与技能同款投影，"/" 候选共用，选中插 @name 意图标记。 */
const senderMcpServers = computed(() =>
	(resources.value?.mcp_servers ?? []).map(({ name, description }) => ({
		name,
		...(description ? { description } : {}),
	})),
);
const memories = computed(() => resources.value?.memory_stores ?? null);
const host = resolveHostCapabilities();
const artifactHost = createArtifactHost(host);
const artifactFeed = computed(() => createSessionArtifacts(props.client, readableSessionId.value));
const remoteArtifacts = shallowRef(artifactFeed.value.getSnapshot());
watch(
	artifactFeed,
	(feed, _previous, onCleanup) => {
		remoteArtifacts.value = feed.getSnapshot();
		const unsubscribe = feed.subscribe(() => {
			remoteArtifacts.value = feed.getSnapshot();
		});
		const stop = feed.start();
		onCleanup(() => {
			unsubscribe();
			stop?.();
		});
	},
	{ immediate: true, flush: "sync" },
);
watch(
	[artifactFeed, () => chat.turnRunning.value, asideOpen],
	([feed, running, open]) => feed.setActivity(running, open),
	{ immediate: true },
);
const artifacts = computed(() =>
	artifactFeed.value.project(remoteArtifacts.value.files, readableSessionId.value ? chat.artifacts.value : []),
);
const artifactActions = useArtifactActions(() => ({
	client: props.client,
	host: artifactHost,
	sessionId: readableSessionId.value ?? undefined,
	artifacts: artifacts.value,
}));
const agentName = (slug: string) => agents.agents.value.find((agent) => agent.slug === slug)?.display_name ?? slug;
const activeSection = computed<SessionSidebarSection>(() => {
	const current = openedSummary.value;
	const state = directory.snapshot.value;
	if (
		current &&
		(current.history_only || (!state.loading && !state.groups.some((group) => group.slug === current.agent_slug)))
	)
		return "recent";
	return selectedFrom.value?.sessionId === sessionId.value ? selectedFrom.value.section : "groups";
});
const activeGroupId = computed(() => (sessionId.value && activeSection.value === "groups" ? agentSlug.value : null));
// 深链可能落在未分页加载的会话。仅从当前可读详情投影摘要，保留目录已有顺序和游标。
const openedSummary = computed(() => {
	const detail = sessionDetail.value;
	if (
		!detail ||
		detail.session_id !== readableSessionId.value ||
		detail.agent_slug !== agentSlug.value ||
		detail.status === "archived"
	)
		return null;
	return detail.history_only
		? SessionSummarySchema.parse(detail)
		: (activeSession.value ?? SessionSummarySchema.parse(detail));
});
function sidebarRows(rows: SessionSummary[], section: SessionSidebarSection, slug?: string) {
	const current = openedSummary.value;
	if (
		current &&
		activeSection.value === section &&
		(section === "recent" || (current.agent_slug === slug && slug === activeGroupId.value)) &&
		!rows.some((row) => row.session_id === current.session_id)
	) {
		return distrustSessions([current, ...rows]);
	}
	return distrustSessions(rows);
}
const groups = computed<SessionSidebarGroup[]>(() => {
	return directory.snapshot.value.groups.map((group) => ({
		id: group.slug,
		name: agentName(group.slug),
		canCreate: agents.agents.value.find((agent) => agent.slug === group.slug)?.permission !== "read",
		sessions: sidebarRows(group.sessions, "groups", group.slug),
		initialized: group.initialized,
		loading: group.loading,
		loadingMore: group.loadingMore,
		hasMore: group.hasMore,
		error: resolveSessionLoadError(group.error, tLayout),
		onLoad: group.load,
		onRetry: group.retry,
		onLoadMore: group.loadMore,
	}));
});
const recent = computed<SessionSidebarPage>(() => ({
	sessions: sidebarRows(directory.snapshot.value.recent.sessions, "recent"),
	initialized: directory.snapshot.value.recent.initialized,
	loading: directory.snapshot.value.recent.loading,
	loadingMore: directory.snapshot.value.recent.loadingMore,
	hasMore: directory.snapshot.value.recent.hasMore,
	error: resolveSessionLoadError(directory.snapshot.value.recent.error, tLayout),
	onRetry: directory.snapshot.value.recent.retry,
	onLoadMore: directory.snapshot.value.recent.loadMore,
}));

const pendingAction = computed(() => directory.actions.value.pending);
const actionBusy = computed(() => directory.actions.value.busy);
const dialogTitle = computed(() =>
	pendingAction.value?.action === "archive"
		? t("chat:sessionDialog.archiveTitle")
		: t("chat:sessionDialog.deleteTitle"),
);
const dialogBody = computed(() => {
	const pending = pendingAction.value;
	if (!pending) return "";
	if (pending.error) return pending.error;
	if (!pending.plan) return t("chat:sessionDialog.planning");
	return [
		pending.action === "archive" ? t("chat:sessionDialog.archiveEffect") : t("chat:sessionDialog.deleteEffect"),
		...pending.plan.diff.map(({ resource }) => resource),
		...(actionBusy.value ? [t("chat:sessionDialog.busyNote")] : []),
	].join("\n\n");
});
const dialogConfirmLabel = computed(() => {
	if (actionBusy.value) return t("chat:sessionDialog.processing");
	return pendingAction.value?.plan ? t("chat:sessionDialog.confirm") : t("chat:sessionDialog.refetchPlan");
});

watch(
	agentSlug,
	(slug) => {
		if (slug) selectedAgent.value = slug;
	},
	{ immediate: true },
);
watch(
	() => agents.agents.value,
	(list) => {
		if (!selectedAgent.value && list[0]) selectedAgent.value = list[0].slug;
	},
	{ immediate: true },
);

function brandLogoSrc(value: string): string {
	try {
		return new URL(value, window.location.href).toString();
	} catch {
		return value;
	}
}

function goToPlaza() {
	navigate({ view: "plaza" });
}

function select(session: SessionSummary, section: SessionSidebarSection) {
	selectedFrom.value = { sessionId: session.session_id, section };
	navigate({ view: "chat", agent: session.agent_slug, session: session.session_id });
}

function openAgent(slug: string) {
	selectedAgent.value = slug;
	selectedFrom.value = null;
	navigate({ view: "chat", agent: slug, session: null });
}

async function newSessionForAgent(slug: string) {
	actionError.value = null;
	try {
		const listed = await directory.checkAgent(slug);
		if (!listed) {
			actionError.value = t("layout:errors.agentDelisted");
			return false;
		}
		if (!agents.agents.value.some((agent) => agent.slug === slug)) {
			actionError.value = t("layout:errors.agentUpdated");
			return false;
		}
		selectedAgent.value = slug;
		navigate({ view: "chat", agent: slug, session: null });
		return true;
	} catch {
		actionError.value = t("layout:errors.agentCheckFailed");
		return false;
	}
}

function rowAction(session: SessionSummary, section: SessionSidebarSection, action: "rename" | SessionAction) {
	if (action === "rename") {
		editing.value = { id: session.session_id, section };
		return;
	}
	void directory.requestAction(session.session_id, action);
}

async function renameSession(id: string, title: string) {
	actionError.value = null;
	try {
		await directory.rename(id, title);
	} catch (error) {
		actionError.value = t("layout:errors.renameFailed", {
			message: error instanceof Error ? error.message : String(error),
		});
	}
}

function finishEditing(id: string) {
	if (editing.value?.id === id) editing.value = null;
}

function loadMore({ section, groupId }: { section: SessionSidebarSection; groupId?: string }) {
	if (section === "recent") {
		directory.snapshot.value.recent.loadMore();
		return;
	}
	directory.snapshot.value.groups.find((group) => group.slug === groupId)?.loadMore();
}

function rememberActionTrigger(event: MouseEvent) {
	if (event.currentTarget instanceof HTMLElement) actionTrigger.value = event.currentTarget;
	// 菜单在下一个 tick 挂载；把焦点交给首项，键盘 Enter 才能直接执行命令。
	let attempts = 0;
	const focusFirst = () => {
		const item = document.querySelector<HTMLElement>('[role="menu"] [role="menuitem"]');
		if (item) {
			item.focus({ preventScroll: true });
			return;
		}
		if (attempts++ < 20) requestAnimationFrame(focusFirst);
	};
	void nextTick(() => requestAnimationFrame(focusFirst));
}

function cancelAction() {
	directory.cancelAction();
	const target = actionTrigger.value;
	if (!target) return;
	void nextTick(() => requestAnimationFrame(() => target.focus({ preventScroll: true })));
}

function confirmAction() {
	if (!actionBusy.value) void directory.confirmAction();
}

function startNewChat(closeSidebar: () => void) {
	navigate({ view: "new" });
	closeSidebar();
}

async function uploadFiles(files: File[]) {
	if (files.length === 0) return;
	try {
		await attachments.upload(files);
	} catch (error) {
		sendError.value = error instanceof Error ? error.message : String(error);
	}
}

function removeAttachment(fileId: string) {
	attachments.remove(fileId);
}

async function pickAndUpload(accept?: string) {
	const scope = draftScope.value;
	const files = await host.pickFiles?.({ multiple: true, accept });
	if (files?.length && scope === draftScope.value) await uploadFiles(files);
}

async function copyMessageText(text: string) {
	if (!(await host.copyText?.(text))) throw new Error(t("chat:errors.copyFailed"));
}

async function openArtifact(fileId: string, contentType?: string) {
	try {
		await artifactActions.open(fileId, contentType);
	} catch (error) {
		sendError.value = error instanceof Error ? error.message : t("chat:errors.previewFailed");
	}
}

async function downloadArtifact(fileId: string) {
	try {
		await artifactActions.download(fileId);
	} catch (error) {
		sendError.value = error instanceof Error ? error.message : t("chat:errors.downloadFailed");
	}
}

const draftAgentSlug = computed(() => (view.value === "chat" ? (agentSlug.value ?? currentAgentSlug.value) : null));
let draftDestination: { agent: string | null; session: string | null } | null = null;
watch([view, draftAgentSlug, sessionId], ([currentView, slug, id]) => {
	// 导航目标单独记录，首条消息开始发送后仍可完成草稿交接。
	const destination = draftDestination;
	draftDestination = null;
	if (currentView === "chat" && destination?.agent === slug && destination.session === id) return;
	local.disconnect();
	draftScope.value += 1;
	attachments.clear();
	draft.value = "";
	writeTarget.value = undefined;
	pendingFirstMessage.value = null;
});
watch(sessionId, (id) => local.controller.select(id ?? undefined), { immediate: true });
watch([readOnly, revoked, detailError], ([read, denied, error]) => {
	if (read || denied || error) local.disconnect();
});
watch([chat.phase, chat.interruptedLocalRequests], ([phase, interrupted]) => {
	if (phase !== "stopping") local.controller.refresh(phase === "requires_action", interrupted);
});
// 等待工具审批、澄清或停止确认仍在同一轮内。只在当前会话真正结束一轮时收回本轮权限。
watch([sessionId, chat.turnRunning], ([id, running], [before, wasRunning]) => {
	if (id && id === before && wasRunning && !running) local.controller.finishTurn();
});

/**
 * 发送编排复用 SDK composer：409 退避重试、并发闸门和「切换目标即中断在途建会话」只在
 * packages/sdk/src/chat/composer.ts 存在一份，与 React 同源。此前这里自带一份重试副本，
 * composer 的策略一变 Vue 就静默分叉，所以连同副本一起删掉。
 */
const composer = useComposer(() => ({
	client: props.client,
	agentSlug: view.value === "chat" ? currentAgentSlug.value : null,
	sessionId: sessionId.value,
	files: stagedFiles.value,
	send: (text, options) => {
		return local.send(
			options.sessionId,
			async (onAcknowledged) => {
				if (readOnly.value || revoked.value || (sessionId.value && sessionId.value !== options.sessionId)) {
					throw new DOMException("Conversation changed", "AbortError");
				}
				await chat.send(text, { ...options, onAcknowledged });
			},
			options.writeTarget,
		);
	},
	onAccepted: (ids: string[]) => {
		attachments.consume(ids);
		writeTarget.value = undefined;
	},
	onSessionCreated: (id, target) => {
		local.prepareFirstSend(id, target);
		// 新会话立刻写进地址（replace）并刷新目录，侧栏分组随之出现。
		const agent = currentAgentSlug.value;
		draftDestination = { agent, session: id };
		navigate({ view: "chat", agent, session: id }, { replace: true });
		void directory.reload();
	},
}));
const sending = computed(() => composer.snapshot.value.pending);

function handleComposerError(error: unknown) {
	if (error instanceof LocalToolsSendError) {
		sendError.value = error.message;
		return;
	}
	const exceeded = readQuotaExceeded(error);
	if (exceeded) {
		quotaError.value = exceeded;
		sendError.value = null;
		return;
	}
	if (error instanceof KitError && (error.code === "forbidden" || error.code === "not_found")) refreshAccess();
	sendError.value = t("chat:errors.sendFailed", {
		message: error instanceof Error ? error.message : String(error),
	});
}

async function send(text: string, skills?: string[], first?: PendingFirstMessage): Promise<boolean> {
	if (!sessionView.value.canSend) return false;
	const state = local.controller.getSnapshot();
	const target = first
		? first.target
		: draftWriteTarget(text, state.enabled, writeTarget.value, retainProtection.value);
	// 有意与 React 保持的差别：重发前先清掉上一次失败横幅，成功发送不会留下过期提示。
	sendError.value = null;
	try {
		checkWriteTarget(target, state);
		// 在发送这一用户手势内申请通知权限；浏览器不支持或拒绝时静默跳过。
		void requestCompletionNotificationPermission();
		await composer.send(text.trim(), skills, target);
		directory.refreshStatuses();
		return true;
	} catch (error) {
		if (target && error instanceof KitError && error.code === "invalid_request") {
			sendError.value = t("chat:writeTarget.unsupported");
			return false;
		}
		if (!(error instanceof DOMException && error.name === "AbortError")) handleComposerError(error);
		return false;
	}
}

async function sendDraft(text: string, skills?: string[], first?: PendingFirstMessage) {
	if ((await send(text, skills, first)) && draft.value === text) draft.value = "";
}

/** 新任务的草稿沿用到聊天页，首条消息只自动发送一次。 */
function startChatWith(agent: string, text: string) {
	draftDestination = { agent, session: null };
	const target = draftWriteTarget(
		text,
		local.controller.getSnapshot().enabled,
		writeTarget.value,
		retainProtection.value,
	);
	pendingFirstMessage.value = { agent, text, target };
	navigate({ view: "chat", agent, session: null });
}

watch(
	[pendingFirstMessage, view, sessionId, agents.loading, agents.error, currentAgent],
	([pending, currentView, currentSessionId, loading, error, agent]) => {
		if (!pending || currentView !== "chat" || currentSessionId !== null || loading || error || !agent) return;
		if (pending.agent !== agent.slug) return;
		pendingFirstMessage.value = null;
		void sendDraft(pending.text, undefined, pending);
	},
);

async function decideApproval(decision: ToolApprovalDecision) {
	if (!sessionView.value.canControl) return;
	try {
		await chat.submitApproval(decision);
	} catch (error) {
		handleComposerError(error);
		throw error;
	}
}

let disposed = false;
onScopeDispose(() => {
	disposed = true;
});
function rejectCloudWrite(approval: ChatToolApproval) {
	const scope = draftScope.value;
	return denyAndDraft(approval, {
		provider: props.chatProvider,
		current: () => ({
			sessionId:
				disposed || draftScope.value !== scope || readOnly.value || revoked.value || detailError.value
					? null
					: sessionId.value,
			phase: chat.phase.value,
			providerTurn: chat.providerTurn.value,
			canSend: chat.canSend.value,
			occupied: Boolean(
				draft.value || writeTarget.value || processingFiles.value || attachmentItems.value.length || sending.value,
			),
		}),
		submit: chat.submitApproval,
		notify: (title, variant) => push({ title, variant }),
		fill: (text, target) => {
			writeTarget.value = target;
			draft.value = text;
		},
	});
}

function stopChat() {
	if (!sessionView.value.canStop) return;
	void local.controller.cancel(() => chat.stop()).catch(handleComposerError);
}

function resync() {
	// SDK 会通过 streamError 保留同步失败提示，权限变化还需刷新会话详情。
	void chat.resync().catch((error) => {
		if (error instanceof KitError && (error.code === "forbidden" || error.code === "not_found")) refreshAccess();
	});
}
</script>

<template>
	<Layout
		:mobile-title="mobileTitle"
		:aside-open="asideOpen"
		:aside-label="t('chat:header.asideLabel')"
		@aside-open-change="(open) => (asideOpen = open)"
	>
		<template v-if="view === 'chat'" #aside="{ closeButton }">
			<AsidePanel
				v-if="!revoked && (currentAgent || sessionDetail)"
				v-model:collapsed-sections="collapsedAsideSections"
				:active="asideOpen"
				:agent="currentAgent"
				:resources="resources"
				:memories="memories"
				:artifacts="artifacts"
				:artifacts-loading="remoteArtifacts.loading && !artifacts.length"
				:artifacts-error="remoteArtifacts.error"
				@artifacts-retry="artifactFeed.retry"
				:multi-agent="chat.multiAgent.value"
				:on-artifact-open="openArtifact"
				:on-artifact-download="downloadArtifact"
			>
				<template #closeButton>
					<VNodeHost v-if="closeButton" :node="closeButton" />
				</template>
			</AsidePanel>
		</template>
		<template #sidebar="{ closeSidebar, closeButton }">
			<SessionSidebar
				:groups="groups"
				:recent="recent"
				:active-id="sessionId"
				:active-status="activeStatus"
				:active-section="activeSection"
				:active-group-id="activeGroupId"
				:editing="editing"
				:action-error="actionError"
				:on-open-search="() => (searchOpen = true)"
				:loading="directory.snapshot.value.loading"
				:error="resolveSessionLoadError(directory.snapshot.value.error, tLayout)"
				:agent-name="agentName"
				@select="
					(session, section) => {
						select(session, section);
						closeSidebar();
					}
				"
				@new-chat="
					(slug) => void newSessionForAgent(slug).then((opened) => opened && closeSidebar())
				"
				@edited="renameSession"
				@edit-end="finishEditing"
				@load-more="loadMore"
				@dismiss-error="actionError = null"
				@reload="() => void directory.reload()"
			>
				<template #menu="{ session, section }">
					<Menu>
						<MenuTrigger as-child>
							<button
								type="button"
								:aria-label="t('layout:moreActions')"
								:title="t('layout:moreActions')"
								class="grid size-full cursor-pointer place-items-center rounded-[var(--kit-radius-sm)] outline-none"
								@click="rememberActionTrigger"
							>
								<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" class="h-4 w-4">
									<circle cx="5" cy="12" r="1.5" />
									<circle cx="12" cy="12" r="1.5" />
									<circle cx="19" cy="12" r="1.5" />
								</svg>
							</button>
						</MenuTrigger>
						<MenuContent align="end">
							<MenuItem @select="rowAction(session, section, 'rename')">{{ t("layout:rename") }}</MenuItem>
							<MenuItem @select="rowAction(session, section, 'archive')">{{ t("layout:archive") }}</MenuItem>
							<MenuItem class="text-[var(--kit-danger)]" @select="rowAction(session, section, 'delete')">
								{{ t("layout:delete") }}
							</MenuItem>
						</MenuContent>
					</Menu>
				</template>
				<template #header>
					<div class="flex min-h-14 shrink-0 items-center gap-3 px-5 py-3">
						<img
							v-if="!brandLogoFailed"
							data-testid="brand-logo"
							:src="branding.logoUrl ? brandLogoSrc(branding.logoUrl) : AGENT_AVATARS[0]"
							alt=""
							aria-hidden="true"
							class="size-8 shrink-0 rounded-[var(--kit-radius-sm)] object-contain"
							@error="brandLogoFailed = true"
						/>
						<div
							v-else
							data-testid="brand-logo-fallback"
							aria-hidden="true"
							class="grid size-5 shrink-0 place-items-center rounded-[var(--kit-radius-sm)] bg-[var(--kit-fg)] text-[length:var(--kit-text-label)] font-semibold text-[var(--kit-bg)]"
						>
							{{ (branding.productName.trim() || "K").charAt(0).toUpperCase() }}
						</div>
						<span
							data-testid="brand-name"
							:title="branding.productName"
							class="min-w-0 flex-1 truncate text-[length:var(--kit-text-base)] leading-tight font-semibold"
						>
							{{ branding.productName }}
						</span>
						<VNodeHost v-if="closeButton" :node="closeButton" />
					</div>
					<div class="shrink-0 px-3 pb-1">
						<button
							type="button"
							data-testid="sidebar-new-chat"
							:disabled="agents.agents.value.length === 0"
							class="flex w-full cursor-pointer items-center gap-2 rounded-[var(--kit-radius)] bg-[var(--kit-accent)] px-3 py-2 text-left text-[length:var(--kit-text-label)] font-medium text-[var(--kit-accent-fg)] transition-[opacity,transform] duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:opacity-90 active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50"
							@click="startNewChat(closeSidebar)"
						>
							<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="size-3.5">
								<path d="M12 5v14M5 12h14" stroke-linecap="round" />
							</svg>
							{{ t("layout:newChat") }}
						</button>
					</div>
					<nav :aria-label="t('layout:navAria')" class="shrink-0 px-3 pt-1 pb-1">
						<button
							type="button"
							data-testid="sidebar-nav-plaza"
							:aria-current="view === 'plaza' ? 'page' : undefined"
							class="flex w-full items-center gap-2 rounded-[var(--kit-radius-sm)] px-2.5 py-1.5 text-left text-[length:var(--kit-text-label)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-nav-active)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
							:class="view === 'plaza' ? 'bg-[var(--kit-nav-active)] font-medium' : ''"
							@click="
								() => {
									goToPlaza();
									closeSidebar();
								}
							"
						>
							<svg
								aria-hidden="true"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.5"
								class="size-4 shrink-0"
								:class="view === 'plaza' ? 'text-[var(--kit-fg)]' : 'text-[var(--kit-fg-muted)]'"
							>
								<rect x="3" y="3" width="7.5" height="7.5" rx="1.5" />
								<rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" />
								<rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" />
								<rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5" />
							</svg>
							{{ t("layout:plaza") }}
						</button>
					</nav>
				</template>
				<template #footer>
					<div class="flex shrink-0 items-center gap-1 border-t border-[var(--kit-border-subtle)] px-3 py-2">
						<MemberAccount :on-security="onSecurity" :member="member" :on-logout="() => emit('logout')">
							<template #language><LanguageSwitcher /></template>
							<template #processDisplay="{ close }">
								<details :key="processDisplay" class="kit-collapse w-52 text-[length:var(--kit-text-label)]">
									<summary data-testid="process-display" class="cursor-pointer rounded-[var(--kit-radius-sm)] p-2 hover:bg-[var(--kit-bg-subtle)]">{{ tLayout("processDisplay.label") }}</summary>
									<button
										v-for="mode in processDisplays"
										:key="mode"
										type="button"
										:data-testid="`process-display-${mode}`"
										:aria-pressed="processDisplay === mode"
										class="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--kit-radius-sm)] p-2 text-left hover:bg-[var(--kit-bg-subtle)]"
										@click="selectProcessDisplay(mode); close()"
									>
										<span>{{ tLayout(`processDisplay.${mode}`) }}
											<span class="block text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">{{ tLayout(`processDisplay.${mode}Hint`) }}</span>
										</span>
										<span v-if="processDisplay === mode" aria-hidden="true">✓</span>
									</button>
								</details>
							</template>
						</MemberAccount>
						<span class="min-w-0 flex-1" />
						<button
							type="button"
							data-testid="sidebar-usage"
							:aria-label="t('layout:views.usage')"
							:title="t('layout:views.usage')"
							:aria-pressed="view === 'usage'"
							class="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--kit-radius-sm)] px-2.5 py-1.5 text-[length:var(--kit-text-label)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-nav-active)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
							:class="view === 'usage' ? 'bg-[var(--kit-nav-active)] text-[var(--kit-fg)]' : 'text-[var(--kit-fg-muted)]'"
							@click="
								() => {
									goToUsage();
									closeSidebar();
								}
							"
						>
							<svg
								aria-hidden="true"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.5"
								stroke-linecap="round"
								stroke-linejoin="round"
								class="size-4"
							>
								<path d="M3 12h4l3-8 4 16 3-8h4" />
							</svg>
							{{ t("layout:views.usage") }}
						</button>
					</div>
				</template>
			</SessionSidebar>
			<SessionSearchDialog
				:open="searchOpen"
				:query="search"
				:items="searchItems"
				:loading="searchView.loading"
				:loading-more="searchView.loadingMore"
				:has-more="searchView.hasMore"
				:error="searchView.error"
				@query-change="(value) => (search = value)"
				@retry="searchView.retry"
				@load-more="searchView.loadMore"
				@update:open="
					(open) => {
						searchOpen = open;
						if (!open) search = '';
					}
				"
				@select="
					(item) => {
						onSearchSelect(item);
						closeSidebar();
					}
				"
			/>
		</template>

		<UsageView v-if="view === 'usage'" :client="props.client" @open-agent="openAgent" />
		<NewChatView
			v-else-if="view === 'new'"
			v-model:value="draft"
			:agents="agents.agents.value"
			:loading="agents.loading.value"
			:loaded="agents.loaded.value"
			:error="agents.error.value"
			:on-retry="agents.reload"
			@send="startChatWith"
			@change-agent="local.disconnect"
		>
			<template #local-tools>
				<LocalToolsButton v-model="writeTarget" :workspace="local" :state="tools" :preview="preview" />
				<LocalPermission :workspace="local" :state="tools" />
			</template>
		</NewChatView>
		<PlazaView v-else-if="view === 'plaza'" :client="props.client" @open="openAgent" />
		<div v-else class="flex min-h-0 flex-1 flex-col">
			<div
				v-if="sendError"
				role="alert"
				class="mx-4 mt-3 flex min-w-0 shrink-0 items-start gap-2.5 rounded-[var(--kit-radius)] border border-[var(--kit-danger)]/40 bg-[var(--kit-surface)] p-3 text-[length:var(--kit-text-caption)] leading-relaxed [overflow-wrap:anywhere]"
			>
				<p class="min-w-0 flex-1 text-[var(--kit-danger)]">{{ sendError }}</p>
				<button
					type="button"
					:aria-label="t('workspace:closeError')"
					class="grid size-6 shrink-0 place-items-center rounded-[var(--kit-radius-xs)] text-[var(--kit-fg-muted)] hover:bg-[var(--kit-nav-active)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
					@click="sendError = null"
				>
					<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" class="size-4">
						<path d="M6 6l12 12M18 6 6 18" />
					</svg>
				</button>
			</div>
			<div v-if="sessionId && sessionDetail && !revoked && sessionUnavailable" class="mx-4 mt-3 shrink-0">
				<ErrorState
					:message="t(chat.streamError.value ? 'chat:errors.syncFailed' : 'chat:errors.connectionEnded')"
					:on-retry="sessionView.canRetry ? resync : undefined"
				/>
			</div>
			<QuotaBanner
				v-if="quotaError"
				:client="props.client"
				:details="quotaError"
				:on-recovered="() => (quotaError = null)"
				:on-open-usage="() => navigate({ view: 'usage' })"
			/>
			<EmptyState v-if="sessionId && (revoked || detailError)"
				:title="revoked ? t('chat:access.unavailable') : (detailError ?? '')" />
			<EmptyState v-else-if="sessionId && !sessionDetail" :title="t('common:loading')" loading />
			<div v-else-if="!sessionId && agents.error.value" class="p-6">
				<ErrorState :message="agents.error.value" :on-retry="agents.reload" />
			</div>
			<EmptyState v-else-if="!sessionId && agents.loading.value" :title="t('common:loading')" loading />
			<Chat
				v-else-if="currentAgent || sessionDetail"
				:messages="chat.messages.value"
				:process-display="processDisplay"
				:tool-waits="toolWaits(processDisplay, readOnly, chat.messages.value.at(-1), tools)"
				variant="workspace"
				anchor-rail
				:turn-running="chat.turnRunning.value"
				:sending="sending"
				:can-send="sessionView.canSend"
				:skills="senderSkills"
				:mcp-servers="senderMcpServers"
				:on-copy="copyMessageText"
				:on-artifact-open="openArtifact"
				:on-artifact-download="downloadArtifact"
				:scroll-key="sessionId"
				:multi-agent="chat.multiAgent.value"
				@stop="stopChat"
			>
				<template #sender>
					<Clarifications
						v-if="!readOnly && !revoked && !detailError && sessionId && chat.connection.value === 'connected' && chat.phase.value === 'requires_action' && hasClarificationRequest(chat.messages.value, chat.threads.value)"
						:key="sessionId"
						:client="client"
						:session-id="sessionId"
					/>
					<p v-if="readOnly" role="status" class="px-4 py-3 text-center text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]">
						{{ t(historyOnly ? 'chat:access.historyOnly' : 'chat:access.readOnly') }}
					</p>
					<ExperienceSender
						v-else
						v-model:value="draft"
						:reset-key="draftScope"
						:items="attachmentItems"
						:skills="senderSkills"
						:mcp-servers="senderMcpServers"
						:turn-running="sessionView.canStop"
						:sending="sending"
						:can-send="sessionView.canSend"
						:disabled="(!sessionId && !currentAgent) || attachmentItems.some((item) => item.status === 'uploading') || quotaError !== null"
						:processing="processingFiles"
						:on-drop="uploadFiles"
						:on-pick-file="pickAndUpload"
						:on-remove="removeAttachment"
						:on-send="sendDraft"
						:on-stop="stopChat"
					>
						<template #local-tools>
							<LocalToolsButton :key="sessionId ?? currentAgentSlug ?? undefined" v-model="writeTarget" :workspace="local" :state="tools" :preview="preview" :locked="sending || chat.turnRunning.value" />
							<LocalPermission :key="draftScope" :workspace="local" :state="tools" :locked="sending || chat.turnRunning.value" />
						</template>
					</ExperienceSender>
				</template>
				<template v-if="sessionView.canControl && (chat.approvals.value.length > 0 || tools.pending || tools.awaitingConnection || localPaused)" #approvals>
					<ToolApprovalGroup
						v-if="chat.approvals.value.length"
						:approvals="chat.approvals.value"
						:on-decision="decideApproval"
						:on-deny-and-draft="rejectCloudWrite"
						:on-refresh="chat.refreshApprovals"
						:on-stop="stopChat"
					/>
					<LocalApproval v-if="tools.pending && !localPaused" :workspace="local" :state="tools" :call="tools.pending" :stop="stopChat" />
					<div v-else-if="tools.awaitingConnection || localPaused" :data-testid="localPaused ? 'local-tools-paused' : undefined" class="grid min-w-0 gap-3 rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-3 text-[length:var(--kit-text-label)] [overflow-wrap:anywhere] sm:p-4">
						<p role="status" class="flex items-start gap-2">
							<ToolIcon :size="16" class="mt-1 shrink-0 text-[var(--kit-warning-fg)]" />
							{{ localToolWaiting(tools) }}
						</p>
						<div class="kit-approval-actions">
							<button type="button" @click="stopChat">{{ t("chat:localTools.stop") }}</button>
						</div>
					</div>
				</template>
				<template #empty>
					<template v-if="sessionId && !chat.historyLoaded.value">
						<MessageListSkeleton v-if="!sessionUnavailable" />
					</template>
					<div v-else-if="currentAgent" class="flex min-w-0 flex-1 items-center justify-center py-6">
						<div class="w-full min-w-0">
							<EmptyState
								:title="currentAgent.opening_remarks || t('chat:emptyChat.chatWith', { name: currentAgent.display_name })"
								:hint="readOnly ? undefined : t('workspace:chatHint')"
							/>
							<Prompts
								v-if="!readOnly"
								class="w-full"
								wrap
								:items="
									[...new Set(currentAgent.suggested_prompts)].map((prompt) => ({
										key: prompt,
										label: prompt,
										disabled: !sessionView.canSend || quotaError !== null || processingFiles,
									}))
								"
								:class-names="{ list: 'justify-center' }"
								:on-item-click="({ data }) => void send(data.key)"
							/>
						</div>
					</div>
					<EmptyState v-else :title="t('chat:access.emptyHistory')" />
				</template>
			</Chat>
			<EmptyState v-else :title="t('layout:errors.agentDelisted')" />
		</div>
	</Layout>

	<ConfirmDialog
		v-if="pendingAction"
		:title="dialogTitle"
		:body="dialogBody"
		:busy="actionBusy"
		:confirm-label="dialogConfirmLabel"
		:on-confirm="confirmAction"
		:on-cancel="cancelAction"
	/>
	<ToastViewport :toasts="toasts" @dismiss="dismiss" />
</template>
