import { mergeEventSnapshots, type SessionEvent } from "../protocol/index.ts";

/** 仅在聊天展示层省略空序号，保留有效序号及其他显式空值。 */
function normalize(event: SessionEvent): SessionEvent {
	if (event.metadata?.sequence_number !== null) return event;
	const { metadata, ...rest } = event;
	const { sequence_number: _, ...fields } = metadata;
	return Object.keys(fields).length ? { ...rest, metadata: fields } : rest;
}

/** Provider 已将增量拼成累计快照。完整正文可以变短，状态帧和空文本不能擦除已有消息。 */
export function mergeChatEvent(previous: SessionEvent | undefined, incoming: SessionEvent): SessionEvent {
	let next = normalize(incoming);
	if (
		previous?.content?.length &&
		(next.type === "message" || next.type === "reasoning") &&
		!next.content?.some((block) => block.type !== "text" || block.text)
	) {
		next = { ...next, content: previous.content };
	}
	return mergeEventSnapshots(previous, next);
}
