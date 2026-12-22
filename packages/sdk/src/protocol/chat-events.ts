import { mergeEventSnapshots, snapshotFingerprint } from "./event-snapshots.ts";
import type { SessionEvent } from "./events.ts";

/** Provider 已将增量拼成累计快照。完整正文可以变短，状态帧和空文本不能擦除已有消息。 */
export function mergeChatEvent(previous: SessionEvent | undefined, incoming: SessionEvent): SessionEvent {
	let next = incoming;
	if (
		previous?.content?.length &&
		(next.type === "message" || next.type === "reasoning") &&
		!next.content?.some((block) => block.type !== "text" || block.text)
	) {
		next = { ...next, content: previous.content };
	}
	return mergeEventSnapshots(previous, next);
}

export function partialText(event: SessionEvent) {
	if (
		!event.event_id ||
		(event.type !== "message" && event.type !== "reasoning") ||
		(event.role !== undefined && event.role !== "assistant") ||
		event.is_error ||
		event.metadata?.event_status !== "in_progress" ||
		!event.content?.every((block) => block.type === "text" && typeof block.text === "string")
	)
		return;
	return event.content.at(-1)?.text;
}

function withoutLastText(event: SessionEvent) {
	const content = event.content ?? [];
	const masked = content.map((block, i) => (i === content.length - 1 ? { ...block, text: "" } : block));
	const thread = event.metadata?.thread_id ?? event.metadata?.session_thread_id;
	return snapshotFingerprint({ type: event.type, content: masked, metadata: { thread_id: thread } });
}

/** 跨来源核对生成中的文本。仅前缀关系可暂取较长正文，不能据此判断会话或审批状态。 */
export function reconcileChatPartial(
	current: SessionEvent,
	candidate: SessionEvent,
): { event: SessionEvent; status: "resolved" | "pending" | "incompatible" | "unrelated" } {
	const a = partialText(current);
	const b = partialText(candidate);
	if (!a || !b || current.event_id !== candidate.event_id) return { event: current, status: "unrelated" };
	if (withoutLastText(current) !== withoutLastText(candidate)) return { event: current, status: "incompatible" };
	if (a.startsWith(b)) return { event: current, status: "resolved" };
	if (b.startsWith(a)) return { event: { ...current, content: candidate.content }, status: "resolved" };
	return { event: current, status: "pending" };
}
