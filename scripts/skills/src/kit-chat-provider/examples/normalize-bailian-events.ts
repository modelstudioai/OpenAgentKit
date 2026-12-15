import type { SessionEvent } from "@openagentkit/sdk/protocol";
import { createBailianSessionEventNormalizer } from "@openagentkit/sdk/providers/bailian";

// 每条订阅创建一个处理器，传入 SSE 解帧后解析出的百炼业务对象。
export function createBailianEventHandler(onSnapshot: (event: SessionEvent) => void) {
	const normalizer = createBailianSessionEventNormalizer();
	return (raw: Record<string, unknown>) => {
		const snapshot = normalizer.push(raw);
		if (snapshot) onSnapshot(snapshot);
	};
}
