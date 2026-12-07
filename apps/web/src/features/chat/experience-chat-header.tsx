import type { UseChatResult } from "@openagentkit/sdk/chat/hooks";
import { StatusIndicator, Tooltip } from "@openagentpack/kit-chat-ui";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

export function ExperienceChatHeader({
	menuToggle,
	title,
	historyOnly,
	chat,
	asideOpen,
	onBack,
	onToggleAside,
}: {
	menuToggle: ReactNode;
	title: string;
	historyOnly: boolean;
	chat: UseChatResult;
	asideOpen: boolean;
	onBack: () => void;
	onToggleAside: () => void;
}) {
	const { t } = useTranslation("chat");
	return (
		<header className="flex min-h-11 shrink-0 items-center gap-2 px-3 md:px-4">
			{/* 返回广场入口：桌面在最左，移动端与抽屉开关并排。 */}
			<button
				type="button"
				data-testid="nav-plaza"
				aria-label={t("header.backToPlaza")}
				title={t("header.backToPlaza")}
				onClick={onBack}
				className="grid size-9 shrink-0 place-items-center rounded-[var(--kit-radius-sm)] text-[var(--kit-fg-muted)] transition-colors hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
			>
				<svg
					aria-hidden="true"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.5"
					className="size-4"
				>
					<path d="M19 12H5" />
					<path d="m12 19-7-7 7-7" />
				</svg>
			</button>
			{menuToggle}
			<div className="flex min-w-0 flex-1 items-center gap-2">
				<Tooltip
					className="block min-w-0 flex-1 truncate text-[length:var(--kit-text-base)] font-semibold"
					content={title}
					overflowOnly
				>
					{title}
				</Tooltip>
				{/* 状态紧贴会话标题而不是页头最右：离视线焦点近，切换/重连/生成时更容易被注意到。 */}
				{!historyOnly && (
					<span className="shrink-0">
						<StatusIndicator
							connected={chat.connected}
							turnRunning={chat.turnRunning}
							phase={chat.phase}
							connection={chat.connection}
							error={chat.streamError}
						/>
					</span>
				)}
			</div>
			<button
				type="button"
				aria-pressed={asideOpen}
				aria-label={asideOpen ? t("header.asideCollapse") : t("header.asideExpand")}
				title={asideOpen ? t("header.asideCollapse") : t("header.asideExpand")}
				onClick={onToggleAside}
				className={`grid size-9 shrink-0 place-items-center rounded-[var(--kit-radius-sm)] transition-colors hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] ${
					asideOpen ? "bg-[var(--kit-bg-subtle)] text-[var(--kit-fg)]" : "text-[var(--kit-fg-muted)]"
				}`}
			>
				<svg
					aria-hidden="true"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.5"
					className="size-4"
				>
					<rect x="3" y="4" width="18" height="16" rx="2" />
					<path d="M15 4v16" />
				</svg>
			</button>
			{/* 账号区由 ExperienceLayout 渲染在侧栏 footer，页头只保留导航与状态。 */}
		</header>
	);
}
