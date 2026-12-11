import { Tooltip, useKitPortalContainer } from "@openagentpack/kit-chat-ui";

// 业务侧读取弹层宿主容器：自建弹层可用它对齐组件弹层落点；undefined 表示未配置 Provider（回落 body）。
export function ScopeHint() {
	const container = useKitPortalContainer();
	return (
		<Tooltip content={container ? "弹层挂宿主容器" : "弹层挂 body"}>
			<span>当前弹层落点</span>
		</Tooltip>
	);
}
