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
