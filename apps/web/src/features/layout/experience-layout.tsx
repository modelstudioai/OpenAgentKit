import { useIsMobile } from "@openagentkit/sdk/hooks";
import type { AgentSummary } from "@openagentkit/sdk/protocol";
import { Layout, type LayoutAsideControls, SidebarCollapseHandle } from "@openagentpack/kit-chat-ui";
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
	const viewTitle = {
		usage: t("views.usage"),
		plaza: branding.plazaLabel ?? t("views.plaza"),
		new: t("views.new"),
		chat: t("views.chat"),
	}[view];
	// 桌面侧栏展开/收起（还原业务端 icon rail 形态）：收起走宽度过渡到 56 窄列，品牌标/导航/
	// 搜索/设置的 icon 位保留可点；pill 常驻侧栏右缘垂直居中，收起后压窄列右缘成为展开入口；
	// 不跨刷新持久化，移动端抽屉不参与。
	const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
	const isMobile = useIsMobile();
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
					{/* 展开收起胶囊：共享 kit SidebarCollapseHandle（对齐 bailian-web 左菜单，
					 * absolute right-0 压侧栏右缘；父容器宽度过渡时把手自动跟随）。 */}
					<SidebarCollapseHandle
						collapsed={sidebarCollapsed}
						onToggle={() => setSidebarCollapsed((value) => !value)}
						strings={{ collapse: t("collapseSidebar"), expand: t("expandSidebar") }}
						data-testid="sidebar-collapse"
					/>
				</div>
			)}
		>
			{children}
		</Layout>
	);
}
