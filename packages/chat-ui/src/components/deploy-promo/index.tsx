import { useState } from "react";
import { BrandGithubIcon, DownloadIcon } from "../icons/index.tsx";

/* 关闭状态默认落库键：各端可传 dismissedKey 覆盖，键名沿用 kit.locale 的命名风格。 */
const DEFAULT_DISMISSED_KEY = "kit.deployPromo.dismissed";

const FOCUS_RING = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)]";

export interface DeployPromoCardProps {
	/** 吉祥物插画地址：插画资源归各端资源目录，这里由调用方传入。 */
	mascotSrc: string;
	title: string;
	description: string;
	/** 主按钮文案（员工端「下载客户端」/ 业务侧「下载部署」）。 */
	actionLabel: string;
	onAction: () => void;
	/** GitHub 图标钮点击；省略时不渲染该按钮。 */
	onGithub?: () => void;
	/** 关闭后写入的 localStorage 键；省略时仅在本次会话内隐藏。 */
	dismissedKey?: string;
	ariaLabel?: string;
	githubAriaLabel?: string;
	closeAriaLabel?: string;
	className?: string;
}

/** 部署推广条（设计稿 133-21965 / 133-22508）：700×80 白卡，左侧 96×98 吉祥物插画框
 * （192×160 资产 @2x 显示 96×80，超出框高由 overflow-hidden 裁切）；内容条底色即
 * --kit-shell-bg；右侧 GitHub 图标钮 + 实心主按钮，右上 X 关闭。文案由调用方提供，
 * 员工端与业务侧共用同一份结构。 */
export function DeployPromoCard({
	mascotSrc,
	title,
	description,
	actionLabel,
	onAction,
	onGithub,
	dismissedKey = DEFAULT_DISMISSED_KEY,
	ariaLabel,
	githubAriaLabel,
	closeAriaLabel,
	className,
}: DeployPromoCardProps) {
	const [dismissed, setDismissed] = useState(() => {
		try {
			return localStorage.getItem(dismissedKey) === "1";
		} catch {
			return false;
		}
	});
	if (dismissed) return null;
	const dismiss = () => {
		try {
			localStorage.setItem(dismissedKey, "1");
		} catch {
			// 存储不可用（隐私模式）时只关闭当前会话内的展示
		}
		setDismissed(true);
	};
	return (
		<aside
			aria-label={ariaLabel}
			className={`pointer-events-none absolute inset-x-0 bottom-6 z-10 flex justify-center px-4 ${className ?? ""}`}
		>
			<div className="pointer-events-auto flex h-20 w-[700px] max-w-full items-center overflow-hidden rounded-[var(--kit-radius-panel)] border border-[var(--kit-border)] bg-[var(--kit-surface)] shadow-[var(--kit-shadow)]">
				<img src={mascotSrc} alt="" aria-hidden="true" className="h-[98px] w-24 shrink-0 object-contain" />
				<div className="relative flex h-20 min-w-0 flex-1 items-center gap-4 bg-[var(--kit-shell-bg)] px-8">
					<div className="flex min-w-0 flex-1 flex-col gap-1.5">
						<p className="truncate text-[16px] leading-[22px] font-bold text-[var(--kit-fg)]">{title}</p>
						<p className="truncate text-[length:var(--kit-text-caption)] leading-5 text-[var(--kit-fg-muted)]">
							{description}
						</p>
					</div>
					<div className="flex shrink-0 items-center gap-2.5">
						{onGithub ? (
							<button
								type="button"
								aria-label={githubAriaLabel}
								onClick={onGithub}
								className={`grid size-9 cursor-pointer place-items-center rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] ${FOCUS_RING}`}
							>
								<BrandGithubIcon color="#14151C" className="shrink-0" />
							</button>
						) : null}
						<button
							type="button"
							onClick={onAction}
							className={`flex h-9 cursor-pointer items-center gap-2 rounded-[var(--kit-radius)] bg-[var(--kit-fg)] px-4 text-[length:var(--kit-text-base)] leading-[22px] text-[var(--kit-surface)] transition-[opacity] duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:opacity-90 ${FOCUS_RING}`}
						>
							<DownloadIcon className="shrink-0" />
							<span>{actionLabel}</span>
						</button>
					</div>
					<button
						type="button"
						aria-label={closeAriaLabel}
						onClick={dismiss}
						className="absolute top-2 right-2 grid size-7 cursor-pointer place-items-center text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
					>
						<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.1" className="size-4">
							<path strokeLinecap="round" d="M6 6l12 12M18 6 6 18" />
						</svg>
					</button>
				</div>
			</div>
		</aside>
	);
}
