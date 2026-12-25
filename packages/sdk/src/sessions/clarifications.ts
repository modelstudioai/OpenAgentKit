import type { ChatMessage } from "../messages/types.ts";
import { type ClarificationCall, clarificationFunctionName, KitError } from "../protocol/index.ts";
import type { KitClient } from "../providers/kit/index.ts";

export function hasClarificationRequest(
	messages: readonly ChatMessage[],
	threads: Readonly<Record<string, ChatMessage[]>>,
): boolean {
	const hasCall = (list: readonly ChatMessage[]) =>
		list.some(({ parts }) =>
			parts.some(
				(part) => part.type === "tool" && part.name === clarificationFunctionName && part.status === "running",
			),
		);
	return hasCall(messages) || Object.values(threads).some(hasCall);
}

/** 仅在 SSE 投影表明正在等待澄清时核对待办。历史与会话详情短暂不同步时重新读取，不重发写请求。 */
export function watchClarifications(
	client: Pick<KitClient, "supports" | "clarifications">,
	id: string,
	update: (pending: ClarificationCall[]) => void,
) {
	const controller = new AbortController();
	const { signal } = controller;
	let timer: ReturnType<typeof setTimeout> | undefined;

	async function check() {
		try {
			const { pending } = await client.clarifications(id, signal);
			if (!signal.aborted) update(pending);
		} catch (error) {
			if (signal.aborted) return;
			if (error instanceof KitError && ["unauthorized", "forbidden", "not_found"].includes(error.code)) {
				update([]);
				return;
			}
		}
		if (!signal.aborted) timer = setTimeout(() => void check(), 1500);
	}

	if (client.supports("clarifications")) void check();
	return () => {
		controller.abort();
		clearTimeout(timer);
	};
}
