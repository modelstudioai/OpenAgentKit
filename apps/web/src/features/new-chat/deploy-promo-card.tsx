import { DeployPromoCard as KitDeployPromoCard } from "@openagentpack/kit-chat-ui";
import { useTranslation } from "react-i18next";
import mascotUrl from "../../assets/deploy-promo-mascot.png";

/* 关闭一次后永不再展示；键名沿用 kit.locale 的命名风格。 */
const DISMISSED_KEY = "kit.newTask.deployPromoDismissed";

/** 开源仓库地址（用户指定）：下载通道就绪前，「下载客户端」与 GitHub 图标钮都跳这里。 */
const GITHUB_REPO_URL = "https://github.com/modelstudioai/OpenAgentKit";

/** 员工端部署推广条：结构与样式由 kit-chat-ui 的 DeployPromoCard 提供，本文件只注入文案与资源。 */
export function DeployPromoCard() {
	const { t } = useTranslation("chat");
	const openRepo = () => window.open(GITHUB_REPO_URL, "_blank", "noopener,noreferrer");
	return (
		<KitDeployPromoCard
			mascotSrc={mascotUrl}
			title={t("newChat.deployPromoTitle")}
			description={t("newChat.deployPromoDesc")}
			actionLabel={t("newChat.deployPromoAction")}
			onAction={openRepo}
			onGithub={openRepo}
			dismissedKey={DISMISSED_KEY}
			ariaLabel={t("newChat.deployPromoTitle")}
			githubAriaLabel={t("newChat.deployPromoGithubAria")}
			closeAriaLabel={t("newChat.deployPromoClose")}
		/>
	);
}
