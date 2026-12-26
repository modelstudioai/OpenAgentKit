import { useAgentResources } from "@openagentkit/sdk/agents/hooks";
import type { AgentSummary } from "@openagentkit/sdk/protocol";
import { ErrorState, type SenderRef } from "@openagentpack/kit-chat-ui";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AGENT_AVATARS } from "../../lib/agent-avatars.ts";
import type { LocalWorkspace } from "../../lib/local-tools.ts";
import { stagedAttachmentItems } from "../chat/attachment-items";
import { ExperienceSender } from "../chat/experience-sender";
import { LocalToolsButton } from "../chat/local-tools.tsx";
import type { useDraftAttachments } from "../chat/use-draft-attachments.ts";
import { DeployPromoCard } from "./deploy-promo-card.tsx";

const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";
/* 助手触发框（稿内 r4 帧、pad 0 4）：未选显示「智能体」、选中显示「头像+助手名」，均带点状
 * 下划线示意可点换人（2026-11-30 参考样式稿）；选中头像为内置吉祥物轮训分配（同日拍板接入）。
 * 悬停/展开转 nav-active 底。 */
const TRIGGER =
	"inline-flex cursor-pointer items-center gap-0.5 rounded-[var(--kit-radius-xs)] px-1 text-left transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-nav-active)] aria-expanded:bg-[var(--kit-nav-active)] aria-expanded:font-medium";
/* 欢迎语两行均为 28/500/40 #1F1F1F（稿内 row1 与 row2 同规格）。 */
const GREETING_TEXT = "text-[length:var(--kit-text-display)] leading-10 font-medium text-[var(--kit-fg)]";
const PROMPT_CHIP =
	"flex h-10 shrink-0 cursor-pointer items-center gap-2 rounded-2xl border border-[var(--kit-border)] bg-[var(--kit-surface)] px-4 text-left text-[length:var(--kit-text-base)] leading-[22px] font-medium text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";

/* 功能选择行（稿内 5 个胶囊 + 60px 白渐隐 + 右侧 32 方向钮）：图标为 lucide 等价形 16px。 */
const PROMPT_ICONS = {
	sparkles: (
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
			<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
			<path d="M20 3v4" />
			<path d="M22 5h-4" />
			<path d="M4 17v2" />
			<path d="M5 18H3" />
			<path d="M3 4v2" />
			<path d="M4 5H2" />
		</svg>
	),
	compare: (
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
			<path d="m16 3 4 4-4 4" />
			<path d="M20 7H4" />
			<path d="m8 21-4-4 4-4" />
			<path d="M4 17h16" />
		</svg>
	),
	receipt: (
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
			<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z" />
			<path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8" />
			<path d="M12 17.5v-11" />
		</svg>
	),
	dashboard: (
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
			<rect x="3" y="3" width="7" height="9" rx="1" />
			<rect x="14" y="3" width="7" height="5" rx="1" />
			<rect x="14" y="12" width="7" height="9" rx="1" />
			<rect x="3" y="16" width="7" height="5" rx="1" />
		</svg>
	),
	calendar: (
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
			<path d="M8 2v4" />
			<path d="M16 2v4" />
			<rect x="3" y="4" width="18" height="18" rx="2" />
			<path d="M3 10h18" />
		</svg>
	),
} as const;

type PromptKey = "prompt1" | "prompt2" | "prompt3" | "prompt4" | "prompt5";

const PROMPTS: { key: PromptKey; icon: keyof typeof PROMPT_ICONS }[] = [
	{ key: "prompt1", icon: "sparkles" },
	{ key: "prompt2", icon: "compare" },
	{ key: "prompt3", icon: "receipt" },
	{ key: "prompt4", icon: "dashboard" },
	{ key: "prompt5", icon: "calendar" },
];

/** 新任务页（设计稿 23-7992）：主体 900 簇自上而下为问候两行、workspace Sender（glow 流光）
 * 与功能选择行。稿内页头的体验/详情 tab 不展示（员工端无详情视图，拍板员工端不需要该 tab）。
 * 未选助手时问候为「请选择 智能体」，选中切换「我是 xx」并聚焦输入，不跳转；触发词
 * 恒带点状下划线示意可点（2026-11-30 参考样式稿），行内恒有头像：未选时亮默认形象
 * （内置第 1 张），选中后换该助手的内置头像。
 * 真正发送时经 onSend 把首条消息交给 Shell，由 ChatView 建会话后自动发出。选择面板锚定触发词，在其正下方居中展开。
 * Sender 复用会话页的 ExperienceSender：附件上传/扫描/移除、技能与 MCP 候选、/ 触发选择全量同源；
 * 暂存附件由 Shell 持有的共享控制器保管，进会话页后随首条消息一起建会话发送。 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 视图组装按设计稿自上而下平铺（问候、Sender、功能行、选择面板），拆分反而割裂稿面顺序
export function NewChatView({
	local,
	writeProtection,
	agents,
	agentsLoading,
	agentsLoaded,
	agentsError,
	reloadAgents,
	attachments,
	draft,
	onDraftChange,
	onSend,
}: {
	local?: LocalWorkspace;
	writeProtection?: ReactNode;
	agents: AgentSummary[];
	agentsLoading: boolean;
	/** 目录是否已完成首轮加载（Shell 侧持久 query 快照，跨视图重挂载不重置）。 */
	agentsLoaded: boolean;
	agentsError: string | null;
	reloadAgents: () => void;
	attachments: ReturnType<typeof useDraftAttachments>;
	draft: string;
	onDraftChange: (draft: string) => void;
	onSend: (agentSlug: string, text: string, skills?: string[]) => void;
}) {
	const { t } = useTranslation(["chat", "common"]);
	const [open, setOpen] = useState(false);
	const [keyword, setKeyword] = useState("");
	const [selected, setSelected] = useState<AgentSummary | null>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const senderRef = useRef<SenderRef>(null);
	const promptsRef = useRef<HTMLDivElement>(null);
	/* 时段按打开时刻定格，避免跨时段重渲染闪烁；文案实时走 t，跟随语言切换。 */
	const [hour] = useState(() => new Date().getHours());
	const greeting =
		hour < 12
			? t("newChat.greetingMorning")
			: hour < 18
				? t("newChat.greetingAfternoon")
				: t("newChat.greetingEvening");

	/* 选中助手的技能/MCP 供 "/" 候选与添加菜单；未选时不拉资源。 */
	const resources = useAgentResources(selected?.slug ?? null);
	const senderSkills = useMemo(
		() => (resources?.skills ?? []).map(({ name, description }) => ({ name, ...(description ? { description } : {}) })),
		[resources],
	);
	const senderMcpServers = useMemo(
		() =>
			(resources?.mcp_servers ?? []).map(({ name, description }) => ({
				name,
				...(description ? { description } : {}),
			})),
		[resources],
	);
	const {
		files: stagedFiles,
		pending: pendingFiles,
		failures: failedFiles,
		processing: scanningFiles,
		upload,
		pickFiles,
		remove: removeStagedFile,
	} = attachments;
	const attachmentItems = useMemo(
		() => stagedAttachmentItems({ files: stagedFiles, failures: failedFiles, pending: pendingFiles, t }),
		[stagedFiles, failedFiles, pendingFiles, t],
	);

	const hasAgents = agents.length > 0;
	// 只在首轮目录加载时出骨架；窗口聚焦等后台刷新不再重新亮起（否则每次切回都闪一次）。
	// agentsLoaded 来自 Shell 持有的 query 快照，不随本视图卸载/重挂载重置。
	const resolvingAgents = agentsLoading && !hasAgents && !agentsLoaded;
	/* 头像按全列表序轮训分配（五张依次循环）：搜索过滤时同一助手的头像保持稳定。 */
	const avatarBySlug = useMemo(
		() => new Map(agents.map((agent, index) => [agent.slug, AGENT_AVATARS[index % AGENT_AVATARS.length]])),
		[agents],
	);
	const filtered = useMemo(() => {
		const q = keyword.trim().toLowerCase();
		if (!q) return agents;
		return agents.filter((agent) => `${agent.display_name}${agent.description ?? ""}`.toLowerCase().includes(q));
	}, [agents, keyword]);

	/* 默认选中第一个智能体：列表到达后补默认值，不覆盖用户已选项。 */
	useEffect(() => {
		const first = agents[0];
		if (!selected && first) setSelected(first);
	}, [agents, selected]);

	useEffect(() => {
		if (!open) return;
		setKeyword("");
		searchRef.current?.focus();
	}, [open]);
	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setOpen(false);
				triggerRef.current?.focus();
			}
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (target instanceof Node && !panelRef.current?.contains(target) && !triggerRef.current?.contains(target))
				setOpen(false);
		};
		document.addEventListener("keydown", onKey);
		document.addEventListener("pointerdown", onPointerDown);
		return () => {
			document.removeEventListener("keydown", onKey);
			document.removeEventListener("pointerdown", onPointerDown);
		};
	}, [open]);

	function closePanel() {
		setOpen(false);
	}

	/** 选中即反馈：切「我是 xx」并关面板、聚焦下方输入；会话留待真正发送时创建。 */
	function pick(agent: AgentSummary) {
		if (selected && selected.slug !== agent.slug) {
			attachments.clearDraft();
			local?.disconnect();
		}
		setSelected(agent);
		closePanel();
		senderRef.current?.focus();
	}

	/** 功能选择右缘方向钮：横向滚动露出被渐隐遮住的剩余建议。 */
	function scrollPrompts() {
		const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		promptsRef.current?.scrollBy({ left: 240, behavior: reduced ? "auto" : "smooth" });
	}

	if (agentsError)
		return (
			<div className="flex h-full min-w-0 items-center justify-center">
				<div className="p-6">
					<ErrorState message={agentsError} onRetry={reloadAgents} />
				</div>
			</div>
		);

	const panel = open ? (
		<div
			ref={panelRef}
			data-testid="agent-selector-panel"
			/* 玻璃底与选中蓝底是拍板稿的业务定值；圆角/阴影/动效走冻结 token。
			 * 入场动画只动 opacity，居中平移不会与之冲突。 */
			className="absolute top-full left-1/2 z-20 mt-4 w-96 -translate-x-1/2 rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[rgb(255_255_255_/_93%)] p-1 text-left shadow-[var(--kit-shadow)] backdrop-blur-xl [animation:var(--kit-animate-overlay-in)]"
		>
			{hasAgents ? (
				<>
					<div className="flex p-2">
						{/* 聚焦不出额外描边：边框保持 --kit-border 灰，与 SessionSearchDialog 同款去黑。 */}
						<input
							ref={searchRef}
							type="text"
							value={keyword}
							onChange={(event) => setKeyword(event.target.value)}
							placeholder={t("newChat.searchPlaceholder")}
							aria-label={t("newChat.searchAria")}
							className="h-9 min-w-0 flex-1 rounded-l-[var(--kit-radius)] border border-r-0 border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 text-[length:var(--kit-text-label)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none placeholder:text-[var(--kit-fg-muted)] focus:outline-none"
						/>
						<button
							type="button"
							aria-label={t("newChat.searchButtonAria")}
							className="grid h-9 w-9 shrink-0 place-items-center rounded-r-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
						>
							<svg
								aria-hidden="true"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.5"
								className="size-4"
							>
								<circle cx="10.5" cy="10.5" r="6.5" />
								<path strokeLinecap="round" d="m16 16 4 4" />
							</svg>
						</button>
					</div>
					<p className="px-3 py-1.5 text-[length:var(--kit-text-caption)] leading-5 text-[var(--kit-fg-muted)]">
						{t("newChat.groupLabel")}
					</p>
					{filtered.length > 0 ? (
						<div
							role="listbox"
							aria-label={t("newChat.listAria")}
							className="flex max-h-70 flex-col gap-0.5 overflow-y-auto"
						>
							{filtered.map((agent) => {
								const isSelected = selected?.slug === agent.slug;
								return (
									<div key={agent.slug}>
										<button
											type="button"
											role="option"
											aria-selected={isSelected}
											data-testid={`agent-option-${agent.slug}`}
											onClick={() => pick(agent)}
											className={`flex min-h-14 w-full items-center gap-2 rounded-[var(--kit-radius-control)] py-2 pr-1 pl-3 text-left transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)] ${
												isSelected ? "bg-[#f0f7ff]" : "hover:bg-[var(--kit-nav-active)]"
											}`}
										>
											<img
												src={avatarBySlug.get(agent.slug)}
												alt=""
												aria-hidden="true"
												className="size-8 shrink-0 rounded-lg object-contain"
											/>
											<span className="flex min-w-0 flex-1 flex-col gap-0.5">
												{/* 对号随名称行对齐（设计稿）：不放在整行 items-center 的层。 */}
												<span className="flex items-center gap-2">
													<span className="min-w-0 flex-1 truncate text-[length:var(--kit-text-label)] leading-5 font-semibold text-[var(--kit-fg)]">
														{agent.display_name}
													</span>
													<span className="grid size-5 shrink-0 place-items-center text-[var(--kit-focus)]">
														<svg
															aria-hidden="true"
															viewBox="0 0 18 18"
															fill="none"
															stroke="currentColor"
															strokeWidth="1.1"
															className={isSelected ? "block" : "hidden"}
														>
															<path d="m3.4 9.6 3.6 3.6 7.6-8.4" strokeLinecap="round" strokeLinejoin="round" />
														</svg>
													</span>
												</span>
												{agent.description ? (
													<span className="truncate text-[length:var(--kit-text-caption)] leading-[18px] text-[var(--kit-fg-muted)]">
														{agent.description}
													</span>
												) : null}
											</span>
										</button>
									</div>
								);
							})}
						</div>
					) : (
						<p className="px-3 pt-4 pb-5 text-center text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]">
							{t("newChat.panelEmpty")}
						</p>
					)}
				</>
			) : (
				/* 目录回且为空：下拉仍可打开，仅展示「暂无可用 Agent」 */
				<p
					data-testid="agent-selector-empty"
					className="px-3 pt-4 pb-5 text-center text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]"
				>
					{t("newChat.emptyLine")}
				</p>
			)}
		</div>
	) : null;

	const trigger = resolvingAgents ? (
		<span className="inline-flex items-center gap-1.5" role="status" data-testid="agent-selector-skeleton">
			<span className="sr-only">{t("common:loading")}</span>
			<span aria-hidden className="size-11.5 shrink-0 rounded-lg bg-[var(--kit-bg-subtle)] motion-safe:animate-pulse" />
			<span aria-hidden className="h-7 w-28 rounded-md bg-[var(--kit-bg-subtle)] motion-safe:animate-pulse" />
		</span>
	) : (
		<span className="relative inline-flex">
			<button
				type="button"
				ref={triggerRef}
				data-testid="agent-selector-trigger"
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-label={t("newChat.triggerAria")}
				className={TRIGGER}
				onClick={() => setOpen((value) => !value)}
			>
				<img
					src={selected ? avatarBySlug.get(selected.slug) : AGENT_AVATARS[0]}
					alt=""
					aria-hidden="true"
					className="mr-1.5 size-11.5 shrink-0 rounded-lg object-contain"
				/>
				<span
					className={`min-w-0 truncate ${GREETING_TEXT} underline decoration-dotted decoration-2 underline-offset-4`}
				>
					{selected ? selected.display_name : t("newChat.pickTrigger")}
				</span>
			</button>
			{panel}
		</span>
	);

	return (
		<div className="flex h-full min-w-0 flex-col overflow-y-auto">
			<div className="relative flex min-h-0 flex-1 items-center justify-center px-4">
				<div className="mx-auto flex w-full max-w-[var(--kit-chat-width)] flex-col gap-9 pb-16">
					<div className="flex flex-col gap-3">
						<div className="flex flex-wrap items-end gap-x-2" aria-live="polite">
							<span className={GREETING_TEXT}>{greeting}</span>
							<span className={GREETING_TEXT}>{t(selected ? "newChat.mePrefix" : "newChat.pickPrefix")}</span>
							{trigger}
						</div>
						<p className={GREETING_TEXT}>{t("newChat.invite")}</p>
					</div>
					{/* 无可用 Agent 时页面结构与新建任务一致：问候 + 输入框都在，空态只体现在发送键置灰与悬停提示。 */}
					<ExperienceSender
						ref={senderRef}
						localTools={
							local && selected && selected.permission !== "read" ? (
								<LocalToolsButton workspace={local} writeProtection={writeProtection} />
							) : null
						}
						items={attachmentItems}
						skills={senderSkills}
						mcpServers={senderMcpServers}
						turnRunning={false}
						/* 未选助手只锁发送键：先想后选的输入路径不被打断。 */
						canSend={Boolean(selected)}
						/* 目录已回且为空：发送键悬停提示「暂无可用 Agent」；加载中不误报空态。 */
						submitBlockedHint={!hasAgents && !resolvingAgents ? t("newChat.emptyLine") : undefined}
						disabled={pendingFiles.length > 0}
						processing={scanningFiles}
						onPickFile={(accept) => void pickFiles(accept)}
						onDrop={(files) => void upload(files)}
						onRemove={removeStagedFile}
						onSend={(text, skills) => {
							if (selected) onSend(selected.slug, text, skills);
						}}
						onStop={() => {}}
						value={draft}
						onValueChange={onDraftChange}
					/>
					{/* 功能选择行：900 内渐隐收边，剩余建议靠方向钮横滚露出。 */}
					<div className="relative">
						<div
							ref={promptsRef}
							className="flex gap-3 overflow-x-auto pr-14 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
						>
							{PROMPTS.map((prompt) => (
								<button
									key={prompt.key}
									type="button"
									data-testid={`new-chat-prompt-${prompt.key}`}
									onClick={() => {
										onDraftChange(t(`newChat.${prompt.key}`));
										senderRef.current?.focus();
									}}
									className={PROMPT_CHIP}
								>
									{PROMPT_ICONS[prompt.icon]}
									<span className="min-w-0">{t(`newChat.${prompt.key}`)}</span>
								</button>
							))}
						</div>
						<div className="pointer-events-none absolute inset-y-0 right-0 w-[60px] bg-gradient-to-l from-[var(--kit-bg)] to-transparent" />
						<button
							type="button"
							aria-label={t("newChat.promptsNext")}
							onClick={scrollPrompts}
							className={`absolute inset-y-0 right-0 grid w-8 cursor-pointer place-items-center text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:text-[var(--kit-fg)] ${FOCUS_RING}`}
						>
							<svg
								aria-hidden="true"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.5"
								strokeLinecap="round"
								strokeLinejoin="round"
								className="size-3"
							>
								<path d="m9 18 6-6-6-6" />
							</svg>
						</button>
					</div>
				</div>
				<DeployPromoCard />
			</div>
		</div>
	);
}
