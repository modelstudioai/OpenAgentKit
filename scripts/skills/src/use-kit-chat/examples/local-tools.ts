import {
	kitLocalFunctions,
	type LocalToolCall,
	type LocalToolDefinition,
	type LocalToolState,
} from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { createLocalToolsController, type LocalToolsState } from "@openagentkit/sdk/sessions";

// 宿主应已由用户在桌面端选择，或通过本机 CLI 的一次性连接码完成认证。
export function attachLocalTools(
	client: KitClient,
	host: { request(input: unknown): Promise<unknown> },
	sessionId: string,
	render: (snapshot: LocalToolsState, pending?: LocalToolCall) => void,
) {
	const tools = createLocalToolsController(client, host);
	const update = () => {
		const state = tools.getSnapshot();
		render(state, state.pending);
	};
	const unsubscribe = tools.subscribe(update);
	tools.select(sessionId);
	update();
	return {
		connect: tools.connect,
		// 只传入用户勾选的 ID，写文件、执行命令、MCP 和 Skill 脚本均逐次确认。
		enable: (selected: string[]) => tools.enable(selected, false),
		beforeSend: () => tools.beforeSend(sessionId),
		// 由本次待办的允许与拒绝按钮调用。不要从历史消息触发。
		decide: tools.decide,
		disconnect: tools.disconnect,
		dispose() {
			unsubscribe();
			tools.dispose();
		},
	};
}

// 仅展示当前会话具备的固定入口。实际授权清单由本机按需提供。
export function sessionEntryNames(state: LocalToolState) {
	return state.mode === "preset" ? kitLocalFunctions().map((tool: LocalToolDefinition) => tool.name) : [];
}
