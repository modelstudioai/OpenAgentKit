import {
	mergeChatEvent,
	reconcileChatPartial,
	type SessionEvent,
	snapshotFingerprint,
} from "@openagentkit/sdk/protocol";

/** 同一订阅、同一事件的累计快照。变化标记仅用于刷新视图，不决定是否传输完成帧。 */
export function applyLiveEvent(previous: SessionEvent | undefined, incoming: SessionEvent) {
	const event = mergeChatEvent(previous, incoming);
	const changed = !previous || snapshotFingerprint(previous) !== snapshotFingerprint(event);
	return { event, changed };
}

/** 仅比较重叠的生成中文本。分叉或结构不兼容时，调用方保留当前正文并核实。 */
export function comparePartialText(visible: SessionEvent, candidate: SessionEvent) {
	const { event, status } = reconcileChatPartial(visible, candidate);
	return { event, status, needsReview: status === "pending" || status === "incompatible" };
}
