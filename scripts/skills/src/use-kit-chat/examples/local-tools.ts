import type { LocalToolCall, LocalToolDefinition, LocalToolState } from "@openagentkit/sdk/protocol";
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

// 只读查看远端登记状态。预置模式由本机连接在运行时提供清单。
export function sessionToolNames(state: LocalToolState) {
	return state.mode === "preset" ? [] : state.tools.map((tool: LocalToolDefinition) => tool.name);
}
