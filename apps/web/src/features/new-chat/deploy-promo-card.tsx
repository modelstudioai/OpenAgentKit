import { BrandGithubIcon, DownloadIcon } from "@openagentpack/kit-chat-ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import mascotUrl from "../../assets/deploy-promo-mascot.png";

/* 关闭一次后永不再展示；键名沿用 kit.locale 的命名风格。 */
const DISMISSED_KEY = "kit.newTask.deployPromoDismissed";

/** 开源仓库地址（用户指定）：与侧栏设置菜单的「访问 Github」同一目标。 */
const GITHUB_REPO_URL = "https://github.com/modelstudioai/OpenAgentKit";

const FOCUS_RING = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)]";

/** 部署推广条（设计稿 133-21965）：700×80 白卡锚定新任务页底部居中。左侧 96×98 吉祥物
 * 插画框（192×160 资产 @2x 显示 96×80，超出框高由 overflow-hidden 裁切）；内容条底色即
 * 外壳 token --kit-shell-bg（与稿内 #14151C05 同值）；右侧 GitHub 36 图标钮 + 实心
 * 「下载客户端」钮（图标为设计稿矢量 16px 描边），右上 X 关闭。
 * 首次进入展示，点 X 写 localStorage 后不再出现。 */
export function DeployPromoCard() {
	const { t } = useTranslation("chat");
	const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISSED_KEY) === "1");
	if (dismissed) return null;
	return (
		<aside
			data-testid="deploy-promo"
			className="pointer-events-none absolute inset-x-0 bottom-6 z-10 flex justify-center px-4"
		>
			<div className="pointer-events-auto flex h-20 w-[700px] max-w-full items-center overflow-hidden rounded-[var(--kit-radius-panel)] border border-[var(--kit-border)] bg-[var(--kit-surface)] shadow-[var(--kit-shadow)]">
				<img src={mascotUrl} alt="" aria-hidden="true" className="h-[98px] w-24 shrink-0 object-contain" />
				<div className="relative flex h-20 min-w-0 flex-1 items-center gap-4 bg-[var(--kit-shell-bg)] px-8">
					<div className="flex min-w-0 flex-1 flex-col gap-1.5">
						<p className="truncate text-[16px] leading-[22px] font-bold text-[var(--kit-fg)]">
							{t("newChat.deployPromoTitle")}
						</p>
						<p className="truncate text-[length:var(--kit-text-caption)] leading-5 text-[var(--kit-fg-muted)]">
							{t("newChat.deployPromoDesc")}
						</p>
					</div>
					<div className="flex shrink-0 items-center gap-2.5">
						<button
							type="button"
							aria-label={t("newChat.deployPromoGithubAria")}
							onClick={() => window.open(GITHUB_REPO_URL, "_blank", "noopener,noreferrer")}
							className={`grid size-9 cursor-pointer place-items-center rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] ${FOCUS_RING}`}
						>
							<BrandGithubIcon color="#14151C" className="shrink-0" />
						</button>
						<button
							type="button"
							className={`flex h-9 cursor-pointer items-center gap-2 rounded-[var(--kit-radius)] bg-[var(--kit-fg)] px-4 text-[length:var(--kit-text-base)] leading-[22px] text-[var(--kit-surface)] transition-[opacity] duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:opacity-90 ${FOCUS_RING}`}
						>
							<DownloadIcon className="shrink-0" />
							<span>{t("newChat.deployPromoAction")}</span>
						</button>
					</div>
					<button
						type="button"
						data-testid="deploy-promo-dismiss"
						aria-label={t("newChat.deployPromoClose")}
						onClick={() => {
							localStorage.setItem(DISMISSED_KEY, "1");
							setDismissed(true);
						}}
						className={`absolute top-2 right-2 grid size-7 cursor-pointer place-items-center text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:text-[var(--kit-fg)] ${FOCUS_RING}`}
					>
						<svg
							aria-hidden="true"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.1"
							className="size-4"
						>
							<path strokeLinecap="round" d="M6 6l12 12M18 6 6 18" />
						</svg>
					</button>
				</div>
			</div>
		</aside>
	);
}
