import {
	Menu,
	MenuContent,
	MenuItem,
	MenuSeparator,
	MenuSub,
	MenuSubContent,
	MenuSubTrigger,
	MenuTrigger,
	type SenderMcpServer,
	type SenderSkill,
} from "@openagentpack/kit-chat-ui";
import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

function Svg(props: { size?: number; stroke?: number; children: ReactNode }) {
	return (
		<svg
			width={props.size ?? 16}
			height={props.size ?? 16}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={props.stroke ?? 1.5}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			{props.children}
		</svg>
	);
}

const PlusIcon = () => (
	<Svg stroke={1.5}>
		<path d="M12 5v14M5 12h14" />
	</Svg>
);

const PaperclipIcon = () => (
	<Svg>
		<path d="M21.4 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.2-9.19a4 4 0 0 1 5.65 5.66L9.4 17.4a2 2 0 0 1-2.83-2.83l8.49-8.48" />
	</Svg>
);

const PuzzleIcon = () => (
	<Svg>
		<path d="M16.5 9.4 7.55 4.24M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.27 6.96 12 12.01l8.73-5.05M12 22.08V12" />
	</Svg>
);

// 菜单条目 16px 图标（设计稿 53-6699 矢量 stroke 1.1@16 → 24 viewBox 折算 1.65）
const WrenchIcon = () => (
	<Svg stroke={1.65}>
		<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
	</Svg>
);

const SettingsIcon = () => (
	<Svg stroke={1.65}>
		<circle cx="12" cy="12" r="3" />
		<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
	</Svg>
);

// 触发钮：32×32 圆图标钮（composer 批次拍板「不做组件」，组合层复用同一 class 串）。
const ROUND_BTN =
	"grid size-8 cursor-pointer place-items-center rounded-full border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50";

/** 计算条目 tooltip 的定位：描述截断（scrollWidth 超出 client 区）才返回坐标，未截断或
 * 无描述由调用方先行短路。气泡挂在条目右侧、垂直居中于条目；右侧放不下时往左收进视口安全区。 */
function tipAnchor(item: HTMLElement, desc: HTMLElement) {
	if (desc.scrollWidth <= desc.clientWidth) return null;
	const rect = item.getBoundingClientRect();
	const top = Math.min(Math.max(rect.top + rect.height / 2, 110), window.innerHeight - 110);
	return {
		left: Math.min(rect.right + 12, window.innerWidth - 8),
		top,
	};
}

/** 条目 hover 深色 tooltip（设计稿 53-6699：黑底圆角、左缘箭头指向条目、标题行+完整描述
 * 多行正文）。kit Tooltip 定型浅色且气泡样式不可覆盖，与稿深色不符，故按稿实现：portal 到
 * body（菜单 overflow-hidden 与滚动容器裁不到），溢出才弹（与「只在截断时提示」约定一致），
 * 条目移出或面板滚动即收。 */
function ItemTip(props: { name: string; description: string; left: number; top: number }) {
	return createPortal(
		<div
			style={{
				position: "fixed",
				left: props.left,
				top: props.top,
				transform: "translateY(-50%)",
				zIndex: 10000,
				maxWidth: 320,
				padding: "12px 16px 12px 20px",
				borderRadius: 10,
				background: "#1f1f27",
				color: "#fff",
				boxShadow: "0 8px 24px rgb(0 0 0 / 25%)",
			}}
		>
			{/* 左缘箭头：旋转方块叠出三角，指向触发条目 */}
			<span
				aria-hidden="true"
				style={{
					position: "absolute",
					left: -5,
					top: "50%",
					width: 10,
					height: 10,
					background: "#1f1f27",
					transform: "translateY(-50%) rotate(45deg)",
				}}
			/>
			<div style={{ fontSize: 13, fontWeight: 600, lineHeight: "22px" }}>{props.name}</div>
			<div style={{ fontSize: 13, lineHeight: "22px", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
				{props.description}
			</div>
		</div>,
		document.body,
	);
}

interface TipState {
	name: string;
	description: string;
	left: number;
	top: number;
}

/** Sender「+」添加菜单（设计稿 53-6699，组合与业务仓 solution-add-menu 同构）：一级两项
 * （添加文件/技能/MCP 二级）。数据由页面注入（当前 Agent 的 skills/mcpServers），没有就开
 * 空面板——触发项始终可点不灰显。技能条目单行：图标+名称在左，描述截断（fg-muted），hover
 * 截断条目弹深色 tooltip；选中态走 kit MenuItem 内置 accent 勾，由草稿 /name 标记派生。
 * MCP 条目为展示行（onSelect preventDefault 不关菜单），插入走「/」候选的 @ 意图标记。 */
export function ExperienceAddMenu(props: {
	skills: SenderSkill[];
	mcpServers: SenderMcpServer[];
	draftSkills: string[];
	disabled?: boolean;
	onToggleSkill: (name: string) => void;
	onPickFile: () => void;
}) {
	const { t } = useTranslation("chat");
	const [tip, setTip] = useState<TipState | null>(null);
	return (
		<Menu>
			<MenuTrigger asChild>
				<button type="button" aria-label={t("sender.addMenu")} disabled={props.disabled} className={ROUND_BTN}>
					<PlusIcon />
				</button>
			</MenuTrigger>
			<MenuContent side="top" onCloseAutoFocus={(event) => event.preventDefault()} className="w-60">
				<MenuItem icon={<PaperclipIcon />} onSelect={props.onPickFile}>
					{t("sender.addFile")}
				</MenuItem>
				<MenuSeparator dashed />
				<MenuSub>
					<MenuSubTrigger icon={<PuzzleIcon />}>{t("sender.skills")}</MenuSubTrigger>
					<MenuSubContent className="w-[300px]">
						{props.skills.length > 0 ? (
							<div
								className="flex max-h-[173px] flex-col gap-0.5 overflow-y-auto overscroll-contain"
								onScroll={() => setTip(null)}
							>
								{props.skills.map((skill) => (
									<MenuItem
										key={skill.name}
										icon={<PuzzleIcon />}
										active={props.draftSkills.includes(skill.name)}
										onSelect={() => props.onToggleSkill(skill.name)}
										onMouseEnter={(event) => {
											if (!skill.description) return;
											const desc = event.currentTarget.querySelector<HTMLElement>("[data-tip-desc]");
											if (!desc) return;
											const anchor = tipAnchor(event.currentTarget, desc);
											setTip(anchor ? { name: skill.name, description: skill.description, ...anchor } : null);
										}}
										onMouseLeave={() => setTip(null)}
									>
										<span className="min-w-0 truncate">{skill.name}</span>
										{skill.description ? (
											<span data-tip-desc className="min-w-0 flex-1 truncate text-[var(--kit-fg-muted)]">
												{skill.description}
											</span>
										) : null}
									</MenuItem>
								))}
							</div>
						) : (
							<div className="py-4 text-center text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
								{t("sender.noSkills")}
							</div>
						)}
						<MenuSeparator dashed />
						<MenuItem
							icon={<SettingsIcon />}
							onSelect={() => {
								// 跳转技能管理页（页面未建，通道就绪后接）
							}}
						>
							{t("sender.manageSkills")}
						</MenuItem>
						{/* tooltip 渲染点两个面板各挂一份：同一时刻只开一个二级面板，只有打开的面板
						    会渲染气泡；随面板卸载，不留孤儿气泡（面板关闭时条目直接 unmount，
						    mouseleave 不会触发） */}
						{tip ? <ItemTip name={tip.name} description={tip.description} left={tip.left} top={tip.top} /> : null}
					</MenuSubContent>
				</MenuSub>
				<MenuSub>
					<MenuSubTrigger icon={<WrenchIcon />}>{t("sender.mcp")}</MenuSubTrigger>
					<MenuSubContent className="w-[300px]">
						{props.mcpServers.length > 0 ? (
							props.mcpServers.map((server) => (
								<MenuItem
									key={server.name}
									icon={<WrenchIcon />}
									onSelect={(event) => event.preventDefault()}
									onMouseEnter={(event) => {
										if (!server.description) return;
										const desc = event.currentTarget.querySelector<HTMLElement>("[data-tip-desc]");
										if (!desc) return;
										const anchor = tipAnchor(event.currentTarget, desc);
										setTip(anchor ? { name: server.name, description: server.description, ...anchor } : null);
									}}
									onMouseLeave={() => setTip(null)}
								>
									<span className="min-w-0 truncate">{server.name}</span>
									{server.description ? (
										<span data-tip-desc className="min-w-0 flex-1 truncate text-[var(--kit-fg-muted)]">
											{server.description}
										</span>
									) : null}
								</MenuItem>
							))
						) : (
							<div className="py-4 text-center text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
								{t("sender.noMcp")}
							</div>
						)}
						<MenuSeparator dashed />
						<MenuItem
							icon={<SettingsIcon />}
							onSelect={() => {
								// 跳转 MCP 管理页（页面未建，通道就绪后接）
							}}
						>
							{t("sender.manageMcp")}
						</MenuItem>
						{tip ? <ItemTip name={tip.name} description={tip.description} left={tip.left} top={tip.top} /> : null}
					</MenuSubContent>
				</MenuSub>
			</MenuContent>
		</Menu>
	);
}
