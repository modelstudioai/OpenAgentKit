import { DeployPromoCard } from "@openagentpack/kit-chat-ui";

export interface DeployPromoUsageProps {
	mascotSrc: string;
	onDownload: () => void;
	onGithub: () => void;
}

// 文案、插画与跳转都由调用方提供，组件只负责结构与关闭态。
export function DeployPromoUsage(props: DeployPromoUsageProps) {
	return (
		<DeployPromoCard
			mascotSrc={props.mascotSrc}
			title="部署你自己的 Agent 解决方案"
			description="一条命令把 Agent 跑在你的环境里，数据与模型都留在本地。"
			actionLabel="下载部署"
			onAction={props.onDownload}
			onGithub={props.onGithub}
			dismissedKey="demo.deployPromo.dismissed"
		/>
	);
}
