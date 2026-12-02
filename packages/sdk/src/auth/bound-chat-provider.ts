import type { ChatProvider } from "../providers/contract.ts";

/** 保留自定义 Provider 的实例接收者，只有 stream 加上当前认证生命周期的处理。 */
export function bindChatProvider(provider: ChatProvider, stream: ChatProvider["stream"]): ChatProvider {
	return {
		transformMessage: provider.transformMessage?.bind(provider),
		listEvents: provider.listEvents?.bind(provider),
		listThreads: provider.listThreads?.bind(provider),
		listThreadEvents: provider.listThreadEvents?.bind(provider),
		sendMessage: provider.sendMessage.bind(provider),
		interrupt: provider.interrupt.bind(provider),
		toolApprovals: provider.toolApprovals.bind(provider),
		submitToolApproval: provider.submitToolApproval.bind(provider),
		stream,
	};
}
