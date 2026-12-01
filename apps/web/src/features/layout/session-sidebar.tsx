import type { AgentSummary, SessionSummary } from "@openagentkit/sdk/protocol";
import { useSessionSearch } from "@openagentkit/sdk/sessions/hooks";
import {
	BrandGithubIcon,
	CascadeMenu,
	CascadeMenuContent,
	CascadeMenuItem,
	CascadeMenuSeparator,
	CascadeMenuSub,
	CascadeMenuSubContent,
	CascadeMenuSubTrigger,
	CascadeMenuTrigger,
	DownloadIcon,
	EditIcon,
	MenuItem,
	SearchIcon,
	SessionSidebar as SessionDirectory,
	SessionSearchDialog,
	type SessionSearchItem,
	type SessionSidebarGroup,
	type SessionSidebarPage,
	SettingsIcon,
	WorldIcon,
} from "@openagentpack/kit-chat-ui";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { SUPPORTED_LOCALES, setLocale } from "../../i18n/index.ts";
import { AGENT_AVATARS } from "../../lib/agent-avatars.ts";
import { formatBeijingTime } from "../../lib/beijing-time.ts";
import { type Branding, DEFAULT_BRAND_PRODUCT_NAME } from "../../lib/branding.ts";
import type { NavigateFn, ViewId } from "../../lib/use-route.ts";
import type {
	SessionDirectory as SessionDirectoryData,
	SessionDirectorySection,
} from "../../lib/use-session-directory.ts";
import type { MemberAccountProps } from "../auth/member-auth-gate.tsx";

const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";
/** SessionList 操作槽内的触发按钮：槽已带悬停显隐与占位，按钮只补满槽位；
 * outline-none 压掉 button 的 UA outline——聚焦后常驻的描边比焦点提示更抢眼，
 * 键盘提示交给行的 focus-within 显隐。 */
const ROW_TRIGGER_CLASS =
	"grid size-full cursor-pointer place-items-center rounded-[var(--kit-radius-sm)] outline-none";
const ELLIPSIS_ICON = (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className="h-4 w-4">
		<circle cx="5" cy="12" r="1.5" />
		<circle cx="12" cy="12" r="1.5" />
		<circle cx="19" cy="12" r="1.5" />
	</svg>
);
/** 菜单项 16px 图标（设计稿 88-11567）：lucide 等价形（稿内百炼矢量未导出路径，形状语义一致，
 * 色随行内 currentColor）。 */
const MENU_ICONS = {
	rename: (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			className="size-4 shrink-0"
		>
			<path d="M3 7V5a2 2 0 0 1 2-2h2" />
			<path d="M17 3h2a2 2 0 0 1 2 2v2" />
			<path d="M21 17v2a2 2 0 0 1-2 2h-2" />
			<path d="M7 21H5a2 2 0 0 1-2-2v-2" />
			<path d="M7 8h8" />
			<path d="M7 12h10" />
			<path d="M7 16h5" />
		</svg>
	),
	archive: (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			className="size-4 shrink-0"
		>
			<rect width="20" height="5" x="2" y="3" rx="1" />
			<path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
			<path d="M10 12h4" />
		</svg>
	),
	delete: (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			className="size-4 shrink-0"
		>
			<path d="M3 6h18" />
			<path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
			<path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
			<line x1="10" x2="10" y1="11" y2="17" />
			<line x1="14" x2="14" y1="11" y2="17" />
		</svg>
	),
} as const;

/** 导航 tab 栈（设计稿 68-22045）：36 高整宽胶囊，图标 20px、文案 14/22，未选中态同正文色
 * （#14151CCC），激活底 #14151C0F + 500 字重；栈内行距 8（对齐业务侧 Solution 侧栏 23-7991）。
 * 悬停比激活浅一档（业务侧 Solution 菜单悬停 0.04 < 激活 0.06，kit 行同用 nav-active/50）。 */
const TAB =
	"flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-full px-3 text-left text-[length:var(--kit-text-base)] leading-[22px] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none";
const TAB_ACTIVE = `${TAB} bg-[var(--kit-nav-active)] font-medium text-[var(--kit-fg)] ${FOCUS_RING}`;
const TAB_IDLE = `${TAB} text-[var(--kit-fg)] hover:bg-[var(--kit-nav-active)]/50 ${FOCUS_RING}`;
/** 收起态窄列 icon 位：40 方位与 tab 同悬停/激活档位，仅图标无文字。 */
const RAIL_TAB =
	"grid size-10 shrink-0 cursor-pointer place-items-center rounded-xl text-[var(--kit-fg)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-nav-active)]/50";
const RAIL_TAB_ACTIVE = `${RAIL_TAB} bg-[var(--kit-nav-active)] font-medium ${FOCUS_RING}`;
/** 顶部 tab 图标用 kit 设计稿矢量（与业务端 Solution 侧栏同款 Edit/Search 20px）；
 * 广场无设计稿对应，保留原四宫格内联形。 */
const TAB_EDIT_ICON = <EditIcon size={20} className="shrink-0" />;
const TAB_PLAZA_ICON = (
	<svg
		aria-hidden="true"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.5"
		className="size-5 shrink-0"
	>
		<rect x="3" y="3" width="7.5" height="7.5" rx="1.5" />
		<rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" />
		<rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" />
		<rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5" />
	</svg>
);
const TAB_SEARCH_ICON = <SearchIcon size={20} className="shrink-0" />;
/** 页脚设置菜单条目 16px 图标：用量折线沿用原页脚按钮形，退出为 lucide log-out 等价形，
 * 色随行内 currentColor。 */
const SETTINGS_USAGE_ICON = (
	<svg
		aria-hidden="true"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.5"
		strokeLinecap="round"
		strokeLinejoin="round"
		className="size-4 shrink-0"
	>
		<path d="M3 12h4l3-8 4 16 3-8h4" />
	</svg>
);
const SETTINGS_LOGOUT_ICON = (
	<svg
		aria-hidden="true"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.5"
		strokeLinecap="round"
		strokeLinejoin="round"
		className="size-4 shrink-0"
	>
		<path d="M10 4H5v16h5" />
		<path d="M9 12h11" />
		<path d="m16 8 4 4-4 4" />
	</svg>
);

/** 开源仓库与部署包入口（2026-12-01 设置菜单新增）：仓库地址用户指定，部署包暂取主分支 ZIP。 */
const GITHUB_REPO_URL = "https://github.com/modelstudioai/OpenAgentKit";

/** 部署包响应自带 attachment 头：页内 anchor 点击即触发下载，不产生空白跳转页。 */
function downloadDeployPackage() {
	const anchor = document.createElement("a");
	anchor.href = `${GITHUB_REPO_URL}/archive/refs/heads/main.zip`;
	anchor.rel = "noreferrer";
	document.body.append(anchor);
	anchor.click();
	anchor.remove();
}

function brandLogoSrc(value: string): string {
	try {
		return new URL(value, window.location.href).toString();
	} catch {
		return value;
	}
}

/** 品牌 Logo：配置为 Web 路径或在线 URL 时直接加载，未配置使用内置默认形象（智能体头像
 * 第 1 张，2026-11-30 拍板），加载失败回退为首字母标记。 */
function BrandLogo({ logoUrl, productName }: { logoUrl?: string; productName: string }) {
	const [failed, setFailed] = useState(false);
	if (!failed) {
		return (
			<img
				data-testid="brand-logo"
				src={logoUrl ? brandLogoSrc(logoUrl) : AGENT_AVATARS[0]}
				alt=""
				aria-hidden="true"
				className="size-5 shrink-0 rounded-[var(--kit-radius-sm)] object-contain"
				onError={() => setFailed(true)}
			/>
		);
	}
	const mark = productName.trim().charAt(0).toUpperCase() || "K";
	return (
		<div
			data-testid="brand-logo-fallback"
			aria-hidden="true"
			className="grid size-5 shrink-0 place-items-center rounded-[var(--kit-radius-sm)] bg-[var(--kit-fg)] text-[length:var(--kit-text-label)] font-semibold text-[var(--kit-bg)]"
		>
			{mark}
		</div>
	);
}

/** 行尾「更多操作」级联菜单：菜单项维持基线三项（重命名/归档/永久删除）——设计稿 88-11567 虽
 * 另画了置顶、移到项目、导出对话记录、复制 ID，但业务域与既有功能都没有，按「没有就不要加」
 * 不渲染。承载壳用新封装的 CascadeMenu（224 宽弹层、内边距 4、条目间 2、16px 圆角、
 * 0 6px 10px 5% 阴影、危险区前实线分隔线、32 高条目）。弹层悬浮在触发行上方：顶在行顶上约
 * 46、盖过触发行与其上一行，左缘与侧栏右界留 4 间距；触发钮左缘 x = 12 缩进 + 176 行宽 −
 * 36 槽宽 = 152，alignOffset 52 / sideOffset −80 把面板钉到该位。avoidCollisions 关掉 Radix
 * 的避让翻面，列表首行的弹层越出视口顶部时按设计稿裁切，不翻面。重命名进 kit 的分区受控编辑，
 * 归档/永久删除走目录确认弹窗。 */
function SessionRowMenu({ onClick }: { onClick: (action: "rename" | "archive" | "delete") => void }) {
	const { t } = useTranslation("layout");
	return (
		<CascadeMenu>
			<CascadeMenuTrigger asChild>
				<button type="button" aria-label={t("moreActions")} title={t("moreActions")} className={ROW_TRIGGER_CLASS}>
					{ELLIPSIS_ICON}
				</button>
			</CascadeMenuTrigger>
			<CascadeMenuContent className="w-56" alignOffset={52} sideOffset={-80} avoidCollisions={false}>
				<CascadeMenuItem icon={MENU_ICONS.rename} onSelect={() => onClick("rename")}>
					{t("rename")}
				</CascadeMenuItem>
				<CascadeMenuItem icon={MENU_ICONS.archive} onSelect={() => onClick("archive")}>
					{t("archive")}
				</CascadeMenuItem>
				<CascadeMenuSeparator />
				<CascadeMenuItem danger icon={MENU_ICONS.delete} onSelect={() => onClick("delete")}>
					{t("delete")}
				</CascadeMenuItem>
			</CascadeMenuContent>
		</CascadeMenu>
	);
}

/** 页脚设置菜单（还原设计稿 68-14845 footer：用户名 + 齿轮，弹层贴 footer 行底向上展开）：
 * 中英切换、我的用量、退出登录收进同一入口。壳与行菜单同款（CascadeMenu 定型条目），
 * 弹层几何随 footer 重排补偿（行 32 齿轮填满 + 缩进 14：齿轮较旧行位下移 4 右移 2，
 * sideOffset −24 / alignOffset 50 保持面板底距行底 8、左缘钉在侧栏右界外 4 的绝对位置），
 * avoidCollisions 关掉 Radix 避让翻面保精确偏移。语言为二级菜单，当前语言带选中勾。 */
function SidebarSettingsMenu({ onUsage, onLogout }: { onUsage: () => void; onLogout: () => void }) {
	const { t } = useTranslation("layout");
	const { t: tCommon } = useTranslation("common");
	const { t: tAuth } = useTranslation("auth");
	const { i18n } = useTranslation();
	const isEn = i18n.resolvedLanguage === "en";
	return (
		<CascadeMenu>
			<CascadeMenuTrigger asChild>
				<button
					type="button"
					data-testid="sidebar-settings"
					aria-label={t("settings")}
					title={t("settings")}
					className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-xl text-[var(--kit-fg)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-nav-active)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
				>
					<SettingsIcon size={16} className="shrink-0" />
				</button>
			</CascadeMenuTrigger>
			<CascadeMenuContent side="top" alignOffset={50} sideOffset={-24} avoidCollisions={false} className="w-58">
				<CascadeMenuSub>
					<CascadeMenuSubTrigger icon={<WorldIcon size={16} className="shrink-0" />}>
						{t("language")}
					</CascadeMenuSubTrigger>
					<CascadeMenuSubContent className="w-32">
						{/* MenuItem 基座（CascadeMenuItem 同底座）：active 走 menuitemcheckbox 选中勾。 */}
						{SUPPORTED_LOCALES.map((locale) => (
							<MenuItem
								key={locale}
								active={isEn ? locale === "en" : locale === "zh-CN"}
								onSelect={() => void setLocale(locale)}
							>
								{locale === "zh-CN" ? tCommon("languageSwitcher.zh") : tCommon("languageSwitcher.en")}
							</MenuItem>
						))}
					</CascadeMenuSubContent>
				</CascadeMenuSub>
				<CascadeMenuSeparator />
				<CascadeMenuItem icon={SETTINGS_USAGE_ICON} onSelect={onUsage}>
					{t("views.usage")}
				</CascadeMenuItem>
				<CascadeMenuItem icon={<DownloadIcon className="shrink-0" />} onSelect={downloadDeployPackage}>
					{t("downloadPackage")}
				</CascadeMenuItem>
				<CascadeMenuItem
					icon={<BrandGithubIcon className="shrink-0" />}
					onSelect={() => window.open(GITHUB_REPO_URL, "_blank", "noopener,noreferrer")}
				>
					{t("visitGithub")}
				</CascadeMenuItem>
				<CascadeMenuItem icon={SETTINGS_LOGOUT_ICON} onSelect={onLogout}>
					{tAuth("logout")}
				</CascadeMenuItem>
			</CascadeMenuContent>
		</CascadeMenu>
	);
}

/** 侧栏打开行的实时状态：中性展示词（kit prop 同形），协议相位在 app 层映射后传入。 */
export type SidebarActiveStatus = "running" | "attention" | "failed" | "completed";

export type SessionSidebarProps = MemberAccountProps & {
	branding: Branding;
	view: ViewId;
	agents: AgentSummary[];
	directory: SessionDirectoryData;
	agentSlug: string | null;
	sessionId: string | null;
	activeStatus?: SidebarActiveStatus;
	/** 会话流报错的会话 id：其索引状态不可信，进目录前把该行状态清洗为空（archived 小字保留）。 */
	staleStatusId?: string | null;
	navigate: NavigateFn;
	closeSidebar: () => void;
	closeButton: ReactNode;
	/** 桌面收起态窄列：只保留品牌标/导航/搜索/设置的 icon 位，目录与文字列不渲染（移动抽屉恒为完整形态）。 */
	collapsed?: boolean;
};

/** 目录数据与动作的业务粘合：分组换算成 kit 形状（含异常状态清洗），新建核验上架、选中记录
 * 点击来源后跳路由、重命名请求后刷新目录、归档/删除走目录确认弹窗，失败就地提示。 */
function useDirectoryProps({
	view,
	directory,
	agents,
	agentSlug,
	sessionId,
	staleStatusId,
	go,
}: {
	view: ViewId;
	directory: SessionDirectoryData;
	agents: AgentSummary[];
	agentSlug: string | null;
	sessionId: string | null;
	staleStatusId?: string | null;
	go: (target: Parameters<NavigateFn>[0]) => void;
}) {
	const { t } = useTranslation("layout");
	const [actionError, setActionError] = useState<string | null>(null);
	// 编辑态按列表来源（分组/最近）收窄后交给 kit 做分区隔离：同一会话同时渲染在两个分区，
	// 全局 editingId 会让两处编辑框同时挂载，挂载聚焦互相抢焦点后双双关闭。
	const [editing, setEditing] = useState<{ id: string; section: SessionDirectorySection } | null>(null);
	// 页面、智能体或会话切换后，迟到的上架检查不能把用户带回旧目标。
	const checkScope = useMemo(() => ({ view, agentSlug, sessionId, generation: 0 }), [view, agentSlug, sessionId]);
	useEffect(
		() => () => {
			checkScope.generation += 1;
		},
		[checkScope],
	);
	const onNewChat = useCallback(
		async (slug: string) => {
			const generation = ++checkScope.generation;
			setActionError(null);
			try {
				const listed = await directory.checkAgent(slug);
				if (generation !== checkScope.generation) return;
				if (!listed) {
					setActionError(t("errors.agentDelisted"));
					return;
				}
				if (!agents.some((agent) => agent.slug === slug)) {
					setActionError(t("errors.agentUpdated"));
					return;
				}
				go({ view: "chat", agent: slug, session: null });
			} catch {
				if (generation === checkScope.generation) setActionError(t("errors.agentCheckFailed"));
			}
		},
		[agents, directory.checkAgent, go, checkScope, t],
	);
	const onEdited = useCallback(
		(id: string, title: string) => {
			setActionError(null);
			directory
				.rename(id, title)
				.catch((error: unknown) =>
					setActionError(t("errors.renameFailed", { message: error instanceof Error ? error.message : String(error) })),
				);
		},
		[directory.rename, t],
	);
	const dismissError = useCallback(() => setActionError(null), []);
	const requestSessionAction = useCallback(
		(id: string, action: "archive" | "delete") => directory.actions.request(id, action),
		[directory.actions],
	);
	const agentName = useCallback(
		(slug: string) => agents.find((agent) => agent.slug === slug)?.display_name ?? slug,
		[agents],
	);
	// 会话流硬错误的会话（staleStatusId）索引状态不可信（如远端已不存在但索引滞留 running）：目录是
	// 纯展示组件，数据进目录前清洗为无标记状态；archived 的「已归档」小字属目录事实，保留。
	const distrust = useCallback(
		(rows: SessionSummary[]) =>
			staleStatusId == null
				? rows
				: rows.map((session) =>
						session.session_id === staleStatusId
							? { ...session, status: session.status === "archived" ? session.status : undefined }
							: session,
					),
		[staleStatusId],
	);
	const groups = useMemo<SessionSidebarGroup[]>(
		() =>
			directory.groups.map((group) => ({
				id: group.slug,
				name: agentName(group.slug),
				sessions: distrust(group.sessions),
				initialized: group.initialized,
				loading: group.loading,
				loadingMore: group.loadingMore,
				hasMore: group.hasMore,
				error: group.error,
				onLoad: group.load,
				onRetry: group.retry,
				onLoadMore: group.loadMore,
			})),
		[directory.groups, agentName, distrust],
	);
	const recent = useMemo<SessionSidebarPage>(
		() => ({
			sessions: distrust(directory.recent.sessions),
			initialized: directory.recent.initialized,
			loading: directory.recent.loading,
			loadingMore: directory.recent.loadingMore,
			hasMore: directory.recent.hasMore,
			error: directory.recent.error,
			onRetry: directory.recent.retry,
			onLoadMore: directory.recent.loadMore,
		}),
		[directory.recent, distrust],
	);
	const onSelect = useCallback(
		(session: SessionSummary, section: SessionDirectorySection) => {
			checkScope.generation += 1;
			directory.selectFrom(session.session_id, section);
			go({ view: "chat", agent: session.agent_slug, session: session.session_id });
		},
		[checkScope, directory, go],
	);
	const onEditEnd = useCallback((id: string) => setEditing((current) => (current?.id === id ? null : current)), []);
	// render prop：每行渲染时构造菜单元素，session 与来源分区都在这一处闭包里；
	// 「重命名」只点亮来源分区的编辑框，归档/永久删除走目录确认弹窗。
	const menu = useCallback(
		(session: SessionSummary, section: SessionDirectorySection) => (
			<SessionRowMenu
				onClick={(action) => {
					if (action === "rename") setEditing({ id: session.session_id, section });
					else requestSessionAction(session.session_id, action);
				}}
			/>
		),
		[requestSessionAction],
	);
	// 「智能体」分组与「最近」是同一批会话的两个视图，选中高亮与分组自动展开只跟随点击来源分区，
	// 不跨区串台；深链/刷新等外部导航默认落在分组视图，此时按路由的 agent 自动展开所在组。
	const activeSection = directory.selectedFrom?.sessionId === sessionId ? directory.selectedFrom.section : "groups";
	const activeGroupId = sessionId && activeSection === "groups" ? agentSlug : null;
	return {
		groups,
		recent,
		activeSection,
		activeGroupId,
		agentName,
		distrust,
		menu,
		editing,
		onSelect,
		onEdited,
		onEditEnd,
		onNewChat,
		actionError,
		dismissError,
	};
}

/** 收起态窄列（还原业务端 icon rail）：品牌标、三导航与设置的 icon 位保留可点，目录与文字列
 * 不渲染；搜索弹层由完整形态共享传入，aria-label/title 补齐被隐藏的文字。 */
function SidebarRail({
	branding,
	productName,
	view,
	navigate,
	closeSidebar,
	searchDialog,
	onOpenSearch,
	onLogout,
}: {
	branding: Branding;
	productName: string;
	view: ViewId;
	navigate: NavigateFn;
	closeSidebar: () => void;
	searchDialog: ReactNode;
	onOpenSearch: () => void;
} & Pick<MemberAccountProps, "onLogout">) {
	const { t } = useTranslation("layout");
	const plazaActive = view === "plaza";
	const go = useCallback(
		(target: Parameters<NavigateFn>[0]) => {
			navigate(target);
			closeSidebar();
		},
		[navigate, closeSidebar],
	);
	return (
		<aside
			data-testid="experience-sidebar"
			className="flex h-full min-h-0 w-full shrink-0 flex-col items-center gap-1 pt-4 pb-2"
		>
			<div className="grid size-10 shrink-0 place-items-center">
				<BrandLogo key={branding.logoUrl ?? "fallback"} logoUrl={branding.logoUrl} productName={productName} />
			</div>
			<nav aria-label={t("navAria")} className="flex shrink-0 flex-col items-center gap-1 pt-2">
				<button
					type="button"
					data-testid="sidebar-new-chat"
					aria-current={view === "new" ? "page" : undefined}
					aria-label={t("newChat")}
					title={t("newChat")}
					onClick={() => go({ view: "new" })}
					className={view === "new" ? RAIL_TAB_ACTIVE : RAIL_TAB}
				>
					{TAB_EDIT_ICON}
				</button>
				<button
					type="button"
					data-testid="sidebar-nav-plaza"
					aria-current={plazaActive ? "page" : undefined}
					aria-label={t("plaza")}
					title={t("plaza")}
					onClick={() => go({ view: "plaza" })}
					className={plazaActive ? RAIL_TAB_ACTIVE : RAIL_TAB}
				>
					{TAB_PLAZA_ICON}
				</button>
				<button
					type="button"
					data-testid="sidebar-search-trigger"
					aria-label={t("search")}
					title={t("search")}
					onClick={onOpenSearch}
					className={RAIL_TAB}
				>
					{TAB_SEARCH_ICON}
				</button>
			</nav>
			<div className="min-h-0 flex-1" />
			{searchDialog}
			<SidebarSettingsMenu
				onUsage={() => go({ view: "usage" })}
				onLogout={() => void onLogout().catch(() => undefined)}
			/>
		</aside>
	);
}

/** 全局侧栏外壳：品牌 → 新聊天 → 广场 → 会话目录（kit 组件，搜索/分组/最近/错误行）→ 页脚
 * （账号与用量）。rail 框架与导航归 app；目录展示、分页与行内编辑由 kit 承担，业务动作在此收口。 */
export function SessionSidebar({
	branding,
	view,
	agents,
	directory,
	agentSlug,
	sessionId,
	activeStatus,
	staleStatusId,
	navigate,
	closeSidebar,
	closeButton,
	member,
	onLogout,
	collapsed = false,
}: SessionSidebarProps) {
	const { t } = useTranslation("layout");
	const { t: tAuth } = useTranslation("auth");
	const productName = branding.productName.trim() || DEFAULT_BRAND_PRODUCT_NAME;
	/* tab 栈高亮：新任务点亮 view=new，广场点亮 view=plaza；搜索 tab 只开弹窗，不承载路由。 */
	const plazaActive = view === "plaza";
	const go = useCallback(
		(target: Parameters<NavigateFn>[0]) => {
			navigate(target);
			closeSidebar();
		},
		[navigate, closeSidebar],
	);
	const {
		groups,
		recent,
		activeSection,
		activeGroupId,
		agentName,
		distrust,
		menu,
		editing,
		onSelect,
		onEdited,
		onEditEnd,
		onNewChat,
		actionError,
		dismissError,
	} = useDirectoryProps({ view, directory, agents, agentSlug, sessionId, staleStatusId, go });
	// 后端检索状态在 app 层持有（kit 元素不 fetch）：防抖、游标分页与取消都归 useSessionSearch；
	// 检索弹窗经侧栏搜索框触发，行映射沿用目录口径清洗，时间列由业务按展示时区格式化。
	// 空查询回退目录最近会话（打开即有列表），输入后切后端检索；两者分页状态随来源切换。
	const [keyword, setKeyword] = useState("");
	const [searchOpen, setSearchOpen] = useState(false);
	const search = useSessionSearch(keyword);
	const hasQuery = keyword.trim().length > 0;
	const toSearchItem = useCallback(
		(session: SessionSummary) => ({
			id: session.session_id,
			title: session.title || session.agent_slug,
			meta: agentName(session.agent_slug),
			date: formatBeijingTime(session.last_event_at ?? session.created_at).slice(0, 10),
		}),
		[agentName],
	);
	const searchItems = useMemo<SessionSearchItem[]>(
		() =>
			hasQuery
				? search.pending
					? []
					: distrust(search.sessions).map(toSearchItem)
				: distrust(directory.recent.sessions).map(toSearchItem),
		[hasQuery, search, directory.recent.sessions, distrust, toSearchItem],
	);
	const searchView = hasQuery
		? {
				loading: search.pending || search.loading,
				loadingMore: search.pending ? false : search.loadingMore,
				hasMore: search.pending ? false : search.hasMore,
				error: search.error,
				retry: search.retry,
				loadMore: search.loadMore,
			}
		: {
				loading: directory.recent.loading,
				loadingMore: directory.recent.loadingMore,
				hasMore: directory.recent.hasMore,
				error: directory.recent.error,
				retry: directory.recent.retry,
				loadMore: directory.recent.loadMore,
			};
	const onSearchSelect = useCallback(
		(item: SessionSearchItem) => {
			const pool = hasQuery ? search.sessions : directory.recent.sessions;
			const session = pool.find((row) => row.session_id === item.id);
			if (session) onSelect(session, hasQuery ? "groups" : "recent");
		},
		[search.sessions, directory.recent.sessions, hasQuery, onSelect],
	);
	useEffect(
		() => directory.watchStatuses(sessionId, activeStatus !== undefined),
		[directory.watchStatuses, sessionId, activeStatus],
	);
	const searchDialog = (
		<SessionSearchDialog
			open={searchOpen}
			onOpenChange={(open) => {
				setSearchOpen(open);
				if (!open) setKeyword("");
			}}
			query={keyword}
			onQueryChange={setKeyword}
			items={searchItems}
			loading={searchView.loading}
			loadingMore={searchView.loadingMore}
			hasMore={searchView.hasMore}
			error={searchView.error}
			onRetry={searchView.retry}
			onLoadMore={searchView.loadMore}
			onSelect={onSearchSelect}
		/>
	);
	/* 收起态窄列（还原业务端 icon rail）：品牌标、三导航与设置的 icon 位保留可点，
	 * 目录/文字列不渲染；搜索弹层与完整形态共用，aria-label 补齐被隐藏的文字。 */
	if (collapsed) {
		return (
			<SidebarRail
				branding={branding}
				productName={productName}
				view={view}
				navigate={navigate}
				closeSidebar={closeSidebar}
				searchDialog={searchDialog}
				onOpenSearch={() => setSearchOpen(true)}
				onLogout={onLogout}
			/>
		);
	}
	return (
		<aside
			data-testid="experience-sidebar"
			className="flex h-full min-h-0 w-full shrink-0 flex-col pt-4 md:w-[var(--kit-sidebar-width)]"
		>
			{/* 设计稿 36:3374：彩色标 20px 在左、品牌名 18/500 在右（设计稿渲染图为准），下接整宽
			 * 胶囊 tab 栈（品牌行与栈间距 8），顺序 新任务/广场/搜索（技能与 MCP 两项按拍板不展示）。
			 * 搜索入口从目录内的占位框改为 tab，testid 沿用 sidebar-search-trigger 供检索流程复用。 */}
			<div className="flex h-11 shrink-0 items-center gap-2.5 pl-6 pr-4">
				<BrandLogo key={branding.logoUrl ?? "fallback"} logoUrl={branding.logoUrl} productName={productName} />
				<span
					data-testid="brand-name"
					title={productName}
					className="min-w-0 flex-1 truncate text-[length:var(--kit-text-prose-subheading)] leading-7 font-medium"
				>
					{productName}
				</span>
				{closeButton}
			</div>
			<nav aria-label={t("navAria")} className="flex shrink-0 flex-col gap-2 px-3 pt-2">
				<button
					type="button"
					data-testid="sidebar-new-chat"
					aria-current={view === "new" ? "page" : undefined}
					onClick={() => go({ view: "new" })}
					className={view === "new" ? TAB_ACTIVE : TAB_IDLE}
				>
					{TAB_EDIT_ICON}
					{t("newChat")}
				</button>
				<button
					type="button"
					data-testid="sidebar-nav-plaza"
					aria-current={plazaActive ? "page" : undefined}
					onClick={() => go({ view: "plaza" })}
					className={plazaActive ? TAB_ACTIVE : TAB_IDLE}
				>
					{TAB_PLAZA_ICON}
					{t("plaza")}
				</button>
				<button
					type="button"
					data-testid="sidebar-search-trigger"
					onClick={() => setSearchOpen(true)}
					className={TAB_IDLE}
				>
					{TAB_SEARCH_ICON}
					{t("search")}
				</button>
			</nav>
			{/* 分隔线（用户拍板覆盖设计稿 DSL 的实线标注）：虚线 #E9E9ED = --kit-border，宽 168
			 * （左右缩进 16），上下留白各 16。 */}
			<div className="mx-4 my-4 shrink-0 border-t border-dashed border-[var(--kit-border)]" />
			<SessionDirectory
				groups={groups}
				recent={recent}
				loading={directory.loading}
				error={directory.error}
				onReload={directory.reload}
				activeId={sessionId}
				activeSection={activeSection}
				activeStatus={activeStatus}
				activeGroupId={activeGroupId}
				onSelect={onSelect}
				onNewChat={(slug) => void onNewChat(slug)}
				menu={menu}
				editing={editing}
				onEdited={onEdited}
				onEditEnd={onEditEnd}
				actionError={actionError}
				onDismissError={dismissError}
				agentName={agentName}
			/>
			{searchDialog}
			{/* 页脚对齐设计稿 68-14845 footer：虚线分隔线（--kit-border），线上 16；线下 8、行高 32
			 * （齿轮 32 正好填满行）、内容宽 172（200 侧栏左右缩进 14）、用户名 14/22 常规字重、
			 * 行到底 8。结构：用户名常驻展示，用量/退出/中英切换收进设置菜单（2026-11-30 拍板）。 */}
			<div className="shrink-0 pb-2">
				<div className="mx-3.5 mt-4 border-t border-dashed border-[var(--kit-border)]" />
				<div className="mt-2 flex h-8 items-center justify-between gap-2 px-3.5">
					<span
						className="min-w-0 truncate text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)]"
						title={member?.username}
					>
						{member?.display_name ?? tAuth("defaultUser")}
					</span>
					<SidebarSettingsMenu
						onUsage={() => go({ view: "usage" })}
						onLogout={() => void onLogout().catch(() => undefined)}
					/>
				</div>
			</div>
		</aside>
	);
}
