"use client";

import { skillInputTokens } from "@openagentkit/sdk/protocol";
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
	Sender,
	type SenderRef,
	Switch,
} from "@openagentpack/kit-chat-ui";
import { Fragment, useRef, useState } from "react";

// 设计还原态 = 业务侧覆盖 --kit-* token（同一份组合代码换皮，演示原则 3）；
// 色值出处见 docs/research/2026-11-20-business-composer-design.md（含可读性替换 #5f656e）。
const SKIN_TOKENS =
	"[--kit-accent:#2564f8] [--kit-accent-fg:#ffffff] [--kit-focus:#2564f8] [--kit-border:#e9e9ed] [--kit-border-subtle:#f2f2f4] [--kit-bg-subtle:rgb(20_21_28/4%)] [--kit-fg:#14151c] [--kit-fg-muted:#5f656e] [--kit-switch-track:rgb(20_21_28/24%)] [--kit-user-bubble:#f5f5f5] [--kit-assistant-bubble:#fafafa]";
// 弹层经 Portal 渲染到 body，token 覆盖要单独挂在 MenuContent 上；面板几何（16px 圆角、浅阴影）为设计值。
const SKIN_PANEL = `${SKIN_TOKENS} [--kit-radius:16px] [--kit-shadow:0_6px_10px_rgb(0_0_0/5%)]`;

type Skin = "design" | "kit";

function skinPanel(skin: Skin) {
	return skin === "design" ? SKIN_PANEL : "";
}

function activeFill(skin: Skin) {
	return skin === "design" ? "data-[active]:bg-[#f0f7ff]" : "data-[active]:bg-[var(--kit-bg-subtle)]";
}

const ROUND_BTN =
	"grid size-8 cursor-pointer place-items-center rounded-full border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";

/** 选中态连接器触发钮：同一圆边框但宽度自适应（对齐原型 .icon-round.is-stack），容纳 IconStack。 */
const ROUND_STACK_BTN =
	"flex h-8 min-w-8 cursor-pointer items-center rounded-full border border-[var(--kit-border)] bg-[var(--kit-surface)] px-1 transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";

const PLUS_ICON = (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="size-4">
		<path d="M12 5v14M5 12h14" strokeLinecap="round" />
	</svg>
);
const PAPERCLIP_ICON = (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4">
		<path
			d="M21.4 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.2-9.19a4 4 0 0 1 5.65 5.66L9.4 17.4a2 2 0 0 1-2.83-2.83l8.49-8.48"
			strokeLinecap="round"
			strokeLinejoin="round"
		/>
	</svg>
);
const PUZZLE_ICON = (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4">
		<path
			d="M16.5 9.4 7.55 4.24M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.27 6.96 12 12.01l8.73-5.05M12 22.08V12"
			strokeLinecap="round"
			strokeLinejoin="round"
		/>
	</svg>
);
const WRENCH_ICON = (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4">
		<path
			d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76-3.76z"
			strokeLinecap="round"
			strokeLinejoin="round"
		/>
	</svg>
);
const BOT_ICON = (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4">
		<rect x="4" y="8" width="16" height="12" rx="3" />
		<path d="M12 8V5m-6 9h.01M18 14h.01M9 17h6" strokeLinecap="round" />
	</svg>
);
const SETTINGS_ICON = (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4">
		<circle cx="12" cy="12" r="3" />
		<path
			d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
			strokeLinecap="round"
			strokeLinejoin="round"
		/>
	</svg>
);
const PLUG_ICON = (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4">
		<path d="M9 3v4m6-4v4M7 7h10v3a5 5 0 0 1-5 5 5 5 0 0 1-5-5V7Zm5 8v6" strokeLinecap="round" strokeLinejoin="round" />
	</svg>
);
const BOOK_ICON = (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4">
		<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" strokeLinecap="round" strokeLinejoin="round" />
		<path
			d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"
			strokeLinecap="round"
			strokeLinejoin="round"
		/>
	</svg>
);
const BOOK_ICON_LG = (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-5">
		<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" strokeLinecap="round" strokeLinejoin="round" />
		<path
			d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"
			strokeLinecap="round"
			strokeLinejoin="round"
		/>
	</svg>
);
const MEMO_ICON = (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4">
		<path
			d="M9 18h6m-5 3h4M12 3a6 6 0 0 0-3.7 10.7c.7.6.7 1.4.7 2.3h6c0-.9 0-1.7.7-2.3A6 6 0 0 0 12 3z"
			strokeLinecap="round"
			strokeLinejoin="round"
		/>
	</svg>
);
const GLOBE_ICON = (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4">
		<circle cx="12" cy="12" r="9" />
		<path d="M3 12h18M12 3c2.7 2.6 4 5.6 4 9s-1.3 6.4-4 9c-2.7-2.6-4-5.6-4-9s1.3-6.4 4-9z" strokeLinecap="round" />
	</svg>
);
const INFO_ICON = (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-4">
		<circle cx="12" cy="12" r="9" />
		<path d="M12 8h.01M12 11v5" strokeLinecap="round" />
	</svg>
);
const CHEVRON_DOWN = (
	<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="size-3.5">
		<path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
	</svg>
);

const SKILLS = [
	{ name: "BPMS官方审审核", description: "每当用户请求查询或处理审批单据时…" },
	{ name: "钉钉文档高级助手", description: "每当用户请求查询或处理文档时…" },
	{ name: "web-search", description: "Search the web for current information…" },
	{ name: "报表生成助手", description: "每当用户请求生成数据报表时…" },
	{ name: "代码审查官", description: "每当用户请求审查代码变更时…" },
	{ name: "会议纪要整理", description: "每当用户请求整理会议记录时…" },
	{ name: "翻译润色", description: "每当用户请求翻译或润色文本时…" },
];
const SKILL_NAMES = SKILLS.map((skill) => skill.name);

function LogoCircle({ text, bg, color, className }: { text: string; bg: string; color: string; className?: string }) {
	return (
		<span
			aria-hidden="true"
			style={{ backgroundColor: bg, color }}
			className={`grid place-items-center rounded-full text-[11px] leading-none font-semibold ${className ?? ""}`}
		>
			{text}
		</span>
	);
}

function PlainLogo({ className }: { className?: string }) {
	return (
		<span
			aria-hidden="true"
			className={`grid place-items-center rounded-full bg-[var(--kit-bg-subtle)] text-[var(--kit-fg-muted)] ${className ?? ""}`}
		>
			<svg
				aria-hidden="true"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.5"
				className="size-3.5"
			>
				<path
					d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76-3.76z"
					strokeLinecap="round"
					strokeLinejoin="round"
				/>
			</svg>
		</span>
	);
}

// 连接器字母 logo 取设计稿品牌填充色的加深示意值（对比度达标）；真实 logo 业务以 img 注入。
const CONNECTORS = [
	{ id: "dingtalk", name: "钉钉文档", text: "钉", bg: "#0958d9" },
	{ id: "yuque", name: "语雀文档", text: "雀", bg: "#188038" },
	{ id: "gmail", name: "Gmail邮箱", text: "G", bg: "#c5221f" },
	{ id: "feishu", name: "飞书文档", text: "飞", bg: "#133c9a" },
	{ id: "skills-market", name: "企业技能市场助手", text: null, bg: null },
	{ id: "hr", name: "企业员工服务助手", text: null, bg: null },
];

function connectorLogo(connector: (typeof CONNECTORS)[number], className: string) {
	return connector.text && connector.bg ? (
		<LogoCircle text={connector.text} bg={connector.bg} color="#ffffff" className={className} />
	) : (
		<PlainLogo className={className} />
	);
}

const KBS = [
	{ id: "docs", name: "产品文档库", meta: "128 个文档 · 更新于 2 天前" },
	{ id: "faq", name: "客服问答库", meta: "356 个文档 · 更新于 5 小时前" },
	{ id: "help", name: "帮助中心库", meta: "96 个文档 · 更新于 1 周前" },
	{ id: "api", name: "API 参考库", meta: "210 个文档 · 更新于 3 天前" },
	{ id: "training", name: "内部培训库", meta: "54 个文档 · 更新于 1 个月前" },
];

function Tag({ children }: { children: React.ReactNode }) {
	return (
		<span className="inline-flex items-center rounded-[var(--kit-radius-xs)] border border-[var(--kit-border)] px-1 text-[length:var(--kit-text-caption)] leading-[15px] text-[var(--kit-fg-muted)]">
			{children}
		</span>
	);
}

function HotTag({ children }: { children: React.ReactNode }) {
	return (
		<span className="inline-flex items-center rounded-[var(--kit-radius-xs)] bg-[var(--kit-accent)] px-1 text-[length:var(--kit-text-caption)] leading-[14px] font-extrabold text-[var(--kit-accent-fg)]">
			{children}
		</span>
	);
}

// 模式行彩色图标取设计稿 DSL 色（业务注入不受组件约束）。
const MODES = [
	{
		id: "AUTO",
		name: "AUTO",
		sub: "自动匹配合适模型，兼顾质量、速度与成本",
		tags: (
			<>
				<Tag>智能路由</Tag>
				<Tag>1M</Tag>
				<HotTag>Hot</HotTag>
			</>
		),
		icon: (
			<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="#531dab" strokeWidth="1.5" className="size-5">
				<path
					d="M9.9 4.2c.7 2.6 1.9 3.8 4.5 4.5-2.6.7-3.8 1.9-4.5 4.5-.7-2.6-1.9-3.8-4.5-4.5 2.6-.7 3.8-1.9 4.5-4.5ZM17.5 12.5c.5 1.8 1.3 2.6 3.1 3.1-1.8.5-2.6 1.3-3.1 3.1-.5-1.8-1.3-2.6-3.1-3.1 1.8-.5 2.6-1.3 3.1-3.1Z"
					strokeLinejoin="round"
				/>
			</svg>
		),
	},
	{
		id: "性能",
		name: "性能",
		sub: "高质量海外模型，速度质量兼顾",
		tags: (
			<>
				<Tag>快速响应</Tag>
				<Tag>256k</Tag>
				<Tag>显式缓存</Tag>
			</>
		),
		icon: (
			<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="#08979c" strokeWidth="1.5" className="size-5">
				<path d="M5 19a9 9 0 1 1 14 0" strokeLinecap="round" />
				<path d="m12 13 3.5-3.5" strokeLinecap="round" strokeLinejoin="round" />
				<circle cx="12" cy="14" r="1.4" />
			</svg>
		),
	},
	{
		id: "均衡",
		name: "均衡",
		sub: "高级推理能力，高质量输出",
		tags: (
			<>
				<Tag>推理增强</Tag>
				<Tag>1M</Tag>
				<Tag>显式缓存</Tag>
			</>
		),
		icon: (
			<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="#2564f8" strokeWidth="1.5" className="size-5">
				<path d="M4 7h9m4 0h3M4 12h3m4 0h9M4 17h13m4 0h-1" strokeLinecap="round" />
				<circle cx="15" cy="7" r="1.6" />
				<circle cx="9" cy="12" r="1.6" />
				<circle cx="19" cy="17" r="1.6" />
			</svg>
		),
	},
	{
		id: "经济",
		name: "经济",
		sub: "标准推理能力，高性价比",
		tags: (
			<>
				<Tag>标准推理</Tag>
				<Tag>1M</Tag>
			</>
		),
		icon: (
			<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="#7aa30a" strokeWidth="1.5" className="size-5">
				<path d="m4 18 5-6 4 3 7-8" strokeLinecap="round" strokeLinejoin="round" />
				<path d="M16 7h4v4" strokeLinecap="round" strokeLinejoin="round" />
			</svg>
		),
	},
];

// 模型 logo 为字母瓦片示意（真实 logo 业务以 img 注入，占位待项目统一替换）；series 用于下拉分组标题，
// 分组结构对齐参考实现（业务自研选择器按模型系列分组）。Omni-Turbo 为 disabled 灰显示意。
const MODELS = [
	{
		id: "通义千问-QwQ-32B",
		name: "通义千问-QwQ-32B",
		sub: "通义千问全模态理解生成大模型",
		series: "通义千问",
		tags: (
			<>
				<Tag>全模态</Tag>
				<Tag>128K</Tag>
			</>
		),
		logo: <LogoCircle text="千" bg="#f3f0ff" color="#615ced" className="size-5 rounded-[var(--kit-radius-xs)]" />,
		disabled: false,
	},
	{
		id: "Deepseek-R1",
		name: "Deepseek-R1",
		sub: "通义千问系列效果最好的模型，中英文code能力、逻辑能力、多语言能力显著提升",
		series: "第三方模型",
		tags: (
			<>
				<Tag>推理模型</Tag>
				<Tag>128K</Tag>
			</>
		),
		logo: <LogoCircle text="D" bg="#f1f5ff" color="#2564f8" className="size-5 rounded-[var(--kit-radius-xs)]" />,
		disabled: false,
	},
	{
		id: "通义千问-Omni-Turbo",
		name: "通义千问-Omni-Turbo",
		sub: "通义千问全新多模态理解生成大模型，支持文本, 图像，语音，视频输入理解和混合输入",
		series: "通义千问",
		tags: (
			<>
				<Tag>文本模型</Tag>
				<Tag>128K</Tag>
			</>
		),
		logo: <LogoCircle text="千" bg="#f3f0ff" color="#615ced" className="size-5 rounded-[var(--kit-radius-xs)]" />,
		disabled: true,
	},
	{
		id: "Phi-4-multimodal-instruct",
		name: "Phi-4-multimodal-instruct",
		sub: "Phi-4-multimodal-instruct 是一个轻量级的开放多模态基础",
		series: "第三方模型",
		tags: (
			<>
				<Tag>文本模型</Tag>
				<Tag>128K</Tag>
			</>
		),
		logo: <LogoCircle text="P" bg="#eff0f3" color="#5f656e" className="size-5 rounded-[var(--kit-radius-xs)]" />,
		disabled: false,
	},
];

type Say = (text: string) => void;

/** 添加菜单：MenuSub 技能二级 + 分区钉底；技能 active 由草稿派生，选中插入 /name 标记。 */
function AddMenu({
	skin,
	draftSkills,
	onToggleSkill,
	say,
}: {
	skin: Skin;
	draftSkills: string[];
	onToggleSkill: (name: string) => void;
	say: Say;
}) {
	return (
		<Menu>
			<MenuTrigger asChild>
				<button type="button" aria-label="添加" className={ROUND_BTN}>
					{PLUS_ICON}
				</button>
			</MenuTrigger>
			<MenuContent
				side="top"
				onCloseAutoFocus={(event) => event.preventDefault()}
				className={`w-60 ${skinPanel(skin)}`}
			>
				<MenuItem icon={PAPERCLIP_ICON} onSelect={() => say("onPickFile()（业务行为：打开文件选择）")}>
					添加文件
				</MenuItem>
				<MenuSeparator />
				<MenuSub>
					<MenuSubTrigger icon={PUZZLE_ICON}>技能</MenuSubTrigger>
					<MenuSubContent className={`w-[300px] ${skinPanel(skin)}`}>
						<div className="flex max-h-[173px] flex-col gap-0.5 overflow-y-auto overscroll-contain">
							{SKILLS.map((skill) => (
								<MenuItem
									key={skill.name}
									icon={PUZZLE_ICON}
									description={skill.description}
									active={draftSkills.includes(skill.name)}
									onSelect={() => onToggleSkill(skill.name)}
								>
									{skill.name}
								</MenuItem>
							))}
						</div>
						<MenuItem
							className="text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]"
							onSelect={() => say("查看更多 (8)（业务行为：跳转技能管理）")}
						>
							查看更多 (8)
						</MenuItem>
						<MenuSeparator dashed />
						<MenuItem icon={SETTINGS_ICON} onSelect={() => say("管理技能（业务行为：跳转技能管理页）")}>
							管理技能
						</MenuItem>
					</MenuSubContent>
				</MenuSub>
				<MenuSub>
					<MenuSubTrigger icon={WRENCH_ICON}>MCP</MenuSubTrigger>
					<MenuSubContent className={`w-[300px] ${skinPanel(skin)}`}>
						<MenuItem icon={WRENCH_ICON} onSelect={() => say("MCP 面板条目（业务组合示意）")}>
							已连接的服务器（示意）
						</MenuItem>
					</MenuSubContent>
				</MenuSub>
				<MenuSeparator />
				<MenuSub>
					<MenuSubTrigger icon={BOT_ICON}>Agent</MenuSubTrigger>
					<MenuSubContent className={`w-[300px] ${skinPanel(skin)}`}>
						<MenuItem icon={BOT_ICON} onSelect={() => say("Agent 面板条目（业务组合示意）")}>
							可用的 Agent（示意）
						</MenuItem>
					</MenuSubContent>
				</MenuSub>
			</MenuContent>
		</Menu>
	);
}

/** 连接器菜单：空态圆钮 ↔ 已选 IconStack 触发钮；行内 Switch 纯视觉，点整行切换不关菜单。 */
function ConnectorMenu({
	skin,
	picked,
	onToggle,
	say,
}: {
	skin: Skin;
	picked: string[];
	onToggle: (id: string) => void;
	say: Say;
}) {
	const pickedLogos = CONNECTORS.filter((c) => picked.includes(c.id)).map((c) => connectorLogo(c, "size-full"));
	return (
		<Menu>
			<MenuTrigger asChild>
				<button type="button" aria-label="连接器" className={pickedLogos.length === 0 ? ROUND_BTN : ROUND_STACK_BTN}>
					{pickedLogos.length === 0 ? PLUG_ICON : <IconStack items={pickedLogos} max={3} />}
				</button>
			</MenuTrigger>
			<MenuContent
				side="top"
				onCloseAutoFocus={(event) => event.preventDefault()}
				className={`w-[310px] ${skinPanel(skin)}`}
			>
				<MenuLabel>连接器</MenuLabel>
				<MenuSeparator />
				<div className="flex max-h-[216px] flex-col gap-0.5 overflow-y-auto overscroll-contain">
					{CONNECTORS.map((connector) => {
						const on = picked.includes(connector.id);
						return (
							<MenuItem
								key={connector.id}
								icon={connectorLogo(connector, "size-5")}
								active={on}
								className="min-h-9"
								onSelect={(event) => {
									event.preventDefault();
									onToggle(connector.id);
								}}
								trailing={
									<span aria-hidden="true" tabIndex={-1} className="pointer-events-none">
										<Switch checked={on} />
									</span>
								}
							>
								{connector.name}
							</MenuItem>
						);
					})}
				</div>
				<MenuSeparator dashed />
				<MenuItem icon={SETTINGS_ICON} onSelect={() => say("管理连接器（业务行为：跳转连接器管理页）")}>
					管理连接器
				</MenuItem>
			</MenuContent>
		</Menu>
	);
}

/** 知识库菜单：PillButton 计数接管右侧；MenuLabel 计数标题行 + 两行行 active，切换不关菜单。 */
function KnowledgeMenu({
	skin,
	picked,
	onToggle,
	say,
}: {
	skin: Skin;
	picked: string[];
	onToggle: (id: string) => void;
	say: Say;
}) {
	return (
		<Menu>
			<MenuTrigger asChild>
				<PillButton
					icon={BOOK_ICON}
					trailing={
						picked.length > 0 ? <span className="font-medium text-[var(--kit-fg)]">{picked.length}</span> : undefined
					}
				>
					知识
				</PillButton>
			</MenuTrigger>
			<MenuContent
				side="top"
				onCloseAutoFocus={(event) => event.preventDefault()}
				className={`w-[310px] ${skinPanel(skin)}`}
			>
				<MenuLabel>
					<span className="grow">选择知识库</span>
					<span className="font-normal text-[length:var(--kit-text-meta)]">已选 {picked.length} 个</span>
				</MenuLabel>
				<MenuSeparator />
				<div className="flex max-h-[280px] flex-col gap-0.5 overflow-y-auto overscroll-contain">
					{KBS.map((kb) => (
						<MenuItem
							key={kb.id}
							icon={BOOK_ICON_LG}
							active={picked.includes(kb.id)}
							className={`min-h-14 ${activeFill(skin)}`}
							onSelect={(event) => {
								event.preventDefault();
								onToggle(kb.id);
							}}
						>
							<span className="flex flex-col gap-0.5">
								<span className="truncate font-semibold">{kb.name}</span>
								<span className="truncate text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
									{kb.meta}
								</span>
							</span>
						</MenuItem>
					))}
				</div>
				<MenuSeparator dashed />
				<MenuItem icon={PLUS_ICON} onSelect={() => say("新建知识库（业务行为：跳转创建流程）")}>
					新建知识库
				</MenuItem>
			</MenuContent>
		</Menu>
	);
}

/** 模型选择器：纯 Menu 组合——模式行 trailing info 接管（选中只有底色无勾）、模型行按系列分组单选出内置勾、
 * disabled 灰显。视觉语言参考业务自研选择器（antd 版）：触发钮回显「图标+名称」，AUTO 文案与系列分组取自线上实现；
 * 单值选中——选模式即视为切到该模式的“模型”，两条列表的 active 互斥。图标为占位，待项目统一替换。 */
function ModelMenu({
	skin,
	picked,
	onPick,
	say,
}: {
	skin: Skin;
	/** 当前唯一选中项（模式或模型），与参考实现的单值语义一致。 */
	picked: { kind: "mode" | "model"; id: string };
	onPick: (kind: "mode" | "model", id: string) => void;
	say: Say;
}) {
	const pickedMode = picked.kind === "mode" ? MODES.find((entry) => entry.id === picked.id) : undefined;
	const pickedModel = picked.kind === "model" ? MODELS.find((entry) => entry.id === picked.id) : undefined;
	const series = [...new Set(MODELS.map((entry) => entry.series))];
	return (
		<Menu>
			<MenuTrigger asChild>
				<button
					type="button"
					className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[length:var(--kit-text-caption)] font-medium text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
				>
					{pickedMode?.icon ?? pickedModel?.logo}
					{pickedMode?.name ?? pickedModel?.name}
					{CHEVRON_DOWN}
				</button>
			</MenuTrigger>
			<MenuContent
				side="top"
				align="end"
				onCloseAutoFocus={(event) => event.preventDefault()}
				className={`w-[362px] ${skinPanel(skin)}`}
			>
				{MODES.map((entry) => (
					<MenuItem
						key={entry.id}
						className={`min-h-[68px] py-3 ${activeFill(skin)}`}
						icon={
							<span className="grid size-8 shrink-0 place-items-center rounded-[var(--kit-radius-xs)] bg-[var(--kit-bg-subtle)]">
								{entry.icon}
							</span>
						}
						active={picked.kind === "mode" && picked.id === entry.id}
						trailing={INFO_ICON}
						onSelect={() => onPick("mode", entry.id)}
					>
						<span className="flex flex-col gap-1">
							<span className="flex min-w-0 items-center gap-1.5">
								<span className="truncate font-semibold">{entry.name}</span>
								<span className="flex items-center gap-1">{entry.tags}</span>
							</span>
							<span className="truncate text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
								{entry.sub}
							</span>
						</span>
					</MenuItem>
				))}
				<MenuSeparator />
				<MenuLabel>
					<span className="grow">推荐模型</span>
					<button
						type="button"
						className="cursor-pointer border-0 bg-transparent p-0 text-[length:var(--kit-text-caption)] text-[var(--kit-accent)]"
						onClick={() => say("更多模型（业务行为：跳转模型广场）")}
					>
						更多模型
					</button>
				</MenuLabel>
				<div className="flex max-h-[320px] flex-col gap-0.5 overflow-y-auto overscroll-contain">
					{series.map((group) => (
						<Fragment key={group}>
							<MenuLabel>{group}</MenuLabel>
							{MODELS.filter((entry) => entry.series === group).map((entry) => (
								<MenuItem
									key={entry.id}
									className={`min-h-14 ${activeFill(skin)}`}
									icon={entry.logo}
									active={picked.kind === "model" && picked.id === entry.id}
									disabled={entry.disabled}
									onSelect={() => onPick("model", entry.id)}
								>
									<span className="flex flex-col gap-1">
										<span className="flex min-w-0 items-center gap-1.5">
											<span className="truncate font-semibold">{entry.name}</span>
											<span className="flex items-center gap-1">{entry.tags}</span>
										</span>
										<span className="truncate text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
											{entry.sub}
										</span>
									</span>
								</MenuItem>
							))}
						</Fragment>
					))}
				</div>
			</MenuContent>
		</Menu>
	);
}

const SEG_BASE =
	"cursor-pointer rounded-full border-0 bg-transparent px-3 py-1 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]";

/** 业务输入框组合验收页：添加菜单 + 连接器 + 知识库 + 模型选择器 + Sender glow，
 * 设计还原态 ↔ kit 默认态皮切换（业务 className 覆盖 --kit-* token）。 */
export function ComposerDemo() {
	const [skin, setSkin] = useState<Skin>("design");
	const [glow, setGlow] = useState(true);
	const [note, setNote] = useState("尚未发生（点「添加」看技能二级与 chip 双向同步）");
	const [draft, setDraft] = useState("");
	const [connectors, setConnectors] = useState(["dingtalk", "yuque", "skills-market", "hr"]);
	const [kbs, setKbs] = useState(["faq", "help", "api"]);
	// 模型选择为单值：选模式即切到该模式的“模型”，触发钮回显当前选中项（对齐参考实现语义）。
	const [picked, setPicked] = useState<{ kind: "mode" | "model"; id: string }>({ kind: "model", id: "Deepseek-R1" });
	const sender = useRef<SenderRef>(null);
	const draftSkills = skillInputTokens(draft, SKILL_NAMES);

	const toggleSkill = (name: string) => {
		if (draftSkills.includes(name)) {
			setDraft(draft.replace(`/${name} `, ""));
			setNote(`从草稿删除 /${name} 标记 → chip 消失、菜单 active 同步消失`);
		} else {
			sender.current?.replaceRange(draft.length, draft.length, `/${name} `);
			setNote(`replaceRange 插入 /${name} 标记 → 编辑区出 chip、菜单项 active`);
		}
	};
	const toggleConnector = (id: string) => {
		const name = CONNECTORS.find((c) => c.id === id)?.name ?? id;
		const on = connectors.includes(id);
		setConnectors((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id]));
		setNote(`onSelect preventDefault → ${on ? "关闭" : "开启"}「${name}」，菜单保持打开`);
	};
	const toggleKb = (id: string) => {
		const name = KBS.find((kb) => kb.id === id)?.name ?? id;
		const on = kbs.includes(id);
		setKbs((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id]));
		setNote(`${on ? "取消" : "选中"}「${name}」→ 触发钮计数与标题行同步`);
	};

	return (
		<div
			className={`flex min-w-0 flex-1 flex-col gap-4 bg-[var(--kit-bg)] p-6 text-[var(--kit-fg)] ${skin === "design" ? SKIN_TOKENS : ""}`}
		>
			<div className="flex flex-wrap items-center gap-3">
				<fieldset
					aria-label="皮肤切换"
					className="m-0 inline-flex min-w-0 items-center rounded-full border border-[var(--kit-border)] p-0.5"
				>
					<button
						type="button"
						aria-pressed={skin === "design"}
						onClick={() => setSkin("design")}
						className={`${SEG_BASE} ${skin === "design" ? "bg-[var(--kit-fg)] text-[var(--kit-bg)]" : ""}`}
					>
						设计还原态
					</button>
					<button
						type="button"
						aria-pressed={skin === "kit"}
						onClick={() => setSkin("kit")}
						className={`${SEG_BASE} ${skin === "kit" ? "bg-[var(--kit-fg)] text-[var(--kit-bg)]" : ""}`}
					>
						kit 默认态
					</button>
				</fieldset>
				<span className="inline-flex items-center rounded-full border border-[var(--kit-border)] p-0.5">
					<button
						type="button"
						aria-pressed={glow}
						onClick={() => setGlow((value) => !value)}
						className={`${SEG_BASE} ${glow ? "bg-[var(--kit-fg)] text-[var(--kit-bg)]" : ""}`}
					>
						流光：{glow ? "开" : "关"}
					</button>
				</span>
				<span className="text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
					同一份组合代码两种皮（还原态 = 业务 className 覆盖 token）；流光开关 = Sender glow prop
				</span>
			</div>
			<div className="flex min-h-[430px] flex-col justify-end gap-3.5 rounded-[var(--kit-radius)] border border-[var(--kit-border-subtle)] bg-[var(--kit-bg-subtle)] p-5">
				<div className="max-w-[440px] self-start rounded-[var(--kit-radius)] border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)] px-3.5 py-2 text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]">
					你好，帮我把上季度的用量数据整理成周报。
				</div>
				<div className="max-w-[440px] self-end rounded-[var(--kit-radius)] border border-[var(--kit-border-subtle)] bg-[var(--kit-user-bubble)] px-3.5 py-2 text-[length:var(--kit-text-label)]">
					好的，请先选择要统计的知识库范围。
				</div>
				<Sender
					ref={sender}
					variant="workspace"
					value={draft}
					onChange={setDraft}
					skills={SKILLS}
					placeholder="和「小炼」一起工作吧（业务占位文案示意）"
					autoSize={{ maxRows: 8 }}
					glow={glow}
					submitDisabled={!draft.trim()}
					onSubmit={(_message, pickedSkills) => {
						setNote(
							pickedSkills?.length
								? `onSubmit（技能：${pickedSkills.join("、")}，业务行为示意）`
								: "onSubmit（无技能标记，业务行为示意）",
						);
					}}
					prefix={
						<>
							<AddMenu skin={skin} draftSkills={draftSkills} onToggleSkill={toggleSkill} say={setNote} />
							<ConnectorMenu skin={skin} picked={connectors} onToggle={toggleConnector} say={setNote} />
							<KnowledgeMenu skin={skin} picked={kbs} onToggle={toggleKb} say={setNote} />
							<PillButton icon={MEMO_ICON} disabled>
								记忆
							</PillButton>
							<PillButton icon={GLOBE_ICON} disabled>
								联网搜
							</PillButton>
						</>
					}
					suffix={(origin) => (
						<>
							<ModelMenu
								skin={skin}
								picked={picked}
								onPick={(kind, id) => {
									setPicked({ kind, id });
									setNote(`单选「${id}」→ 选中即关菜单，触发钮回显图标与名称`);
								}}
								say={setNote}
							/>
							{origin}
						</>
					)}
					className="mx-auto w-full max-w-[700px] shadow-[var(--kit-shadow)]"
				/>
			</div>
			<p role="status" className="text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
				最近动作：<b className="font-semibold text-[var(--kit-fg)]">{note}</b>
			</p>
		</div>
	);
}
