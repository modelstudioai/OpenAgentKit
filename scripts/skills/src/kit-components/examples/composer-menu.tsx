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
