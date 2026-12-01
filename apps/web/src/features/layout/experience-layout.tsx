import { useIsMobile } from "@openagentkit/sdk/hooks";
import type { AgentSummary } from "@openagentkit/sdk/protocol";
import { Layout, type LayoutAsideControls } from "@openagentpack/kit-chat-ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Branding } from "../../lib/branding.ts";
import type { NavigateFn, ViewId } from "../../lib/use-route.ts";
import type { SessionDirectory } from "../../lib/use-session-directory.ts";
import type { MemberAccountProps } from "../auth/member-auth-gate.tsx";
import { SessionSidebar } from "./session-sidebar.tsx";

/** 体验页统一外壳：全局侧栏常驻所有视图（品牌/新聊天/广场/会话目录/账号），
 * 页头只属于聊天视图；目录请求与导航由 Shell 持有后注入，布局不负责数据。 */
export function ExperienceLayout({
	branding,
	view,
	navigate,
	directory,
	agents,
	agentSlug,
	sessionId,
	activeStatus,
	staleStatusId,
	header,
	dialogs,
	aside,
	asideOpen,
	asideLabel,
	onAsideOpenChange,
	children,
	...account
}: MemberAccountProps & {
	branding: Branding;
	view: ViewId;
	navigate: NavigateFn;
	directory: SessionDirectory;
	agents: AgentSummary[];
	agentSlug: string | null;
	sessionId: string | null;
	/** 聊天视图注入的打开行实时状态（运行中/需注意/失败/刚完成）；其余视图缺省。 */
	activeStatus?: "running" | "attention" | "failed" | "completed";
	/** 会话流报错的会话 id：侧栏不展示其不可信的索引状态标记。 */
	staleStatusId?: string | null;
	header?: (menuToggle: ReactNode) => ReactNode;
	dialogs?: ReactNode;
	aside?: ReactNode | ((controls: LayoutAsideControls) => ReactNode);
	asideOpen?: boolean;
	asideLabel?: string;
	onAsideOpenChange?: (open: boolean) => void;
	children: ReactNode;
}) {
	// 未提供 header 时 Layout 只在移动端给标题栏（含抽屉开关），桌面正文不再有公共页头。
	const { t } = useTranslation("layout");
	const viewTitle = { usage: t("views.usage"), plaza: t("views.plaza"), new: t("views.new"), chat: t("views.chat") }[
		view
	];
	// 桌面侧栏展开/收起（还原业务端 icon rail 形态）：收起走宽度过渡到 56 窄列，品牌标/导航/
	// 搜索/设置的 icon 位保留可点；pill 常驻侧栏右缘垂直居中，收起后压窄列右缘成为展开入口；
	// 不跨刷新持久化，移动端抽屉不参与。
	const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
	const isMobile = useIsMobile();
	const collapseLabel = sidebarCollapsed ? t("expandSidebar") : t("collapseSidebar");
	return (
		<Layout
			data-testid="experience-shell"
			header={header}
			mobileTitle={viewTitle}
			dialogs={dialogs}
			aside={aside}
			asideOpen={asideOpen}
			asideLabel={asideLabel}
			onAsideOpenChange={onAsideOpenChange}
			sidebar={({ closeSidebar, closeButton }) => (
				<div className="relative h-full min-h-0 shrink-0">
					<div
						className={`h-full min-h-0 overflow-hidden transition-[width] duration-[var(--kit-duration-base)] ease-[var(--kit-ease-out)] motion-reduce:transition-none ${
							sidebarCollapsed ? "md:w-14" : "md:w-[var(--kit-sidebar-width)]"
						}`}
					>
						<SessionSidebar
							branding={branding}
							view={view}
							navigate={navigate}
							directory={directory}
							agents={agents}
							agentSlug={agentSlug}
							sessionId={sessionId}
							activeStatus={activeStatus}
							staleStatusId={staleStatusId}
							collapsed={!isMobile && sidebarCollapsed}
							closeSidebar={closeSidebar}
							closeButton={closeButton}
							{...account}
						/>
					</div>
					{/* 展开收起胶囊（设计稿规格照业务端 collapsePill：13×42、圆角 100、#F2F2F4 底
					 * 0 1px 4px 8% 阴影，kit token 无对应档位）：中心压侧栏右缘，收起后压 56 窄列右缘
					 * 成为展开入口；after 扩出透明热区让 13px 视觉条可点。 */}
					<button
						type="button"
						data-testid="sidebar-collapse"
						aria-label={collapseLabel}
						title={collapseLabel}
						aria-expanded={!sidebarCollapsed}
						onClick={() => setSidebarCollapsed((value) => !value)}
						className="absolute top-1/2 z-10 hidden h-[42px] w-[13px] -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-[#F2F2F4] text-[rgb(20_21_28/0.6)] shadow-[0_1px_4px_rgb(0_0_0/0.08)] transition-[left] duration-[var(--kit-duration-base)] ease-[var(--kit-ease-out)] after:absolute after:inset-y-0 after:-left-2 after:-right-2 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] motion-reduce:transition-none md:grid"
						style={{ left: sidebarCollapsed ? "calc(3.5rem - 6.5px)" : "calc(var(--kit-sidebar-width) - 6.5px)" }}
					>
						<svg
							aria-hidden="true"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							strokeLinecap="round"
							strokeLinejoin="round"
							className="h-3 w-3"
						>
							{sidebarCollapsed ? <path d="m9 18 6-6-6-6" /> : <path d="m15 18-6-6 6-6" />}
						</svg>
					</button>
				</div>
			)}
		>
			{children}
		</Layout>
	);
}
