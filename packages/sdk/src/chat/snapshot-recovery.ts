import { mergeSnapshotUpdates, type SnapshotUpdate, snapshotFingerprint } from "../protocol/event-snapshots.ts";
import {
	isTerminalSessionStatus,
	reconcileUnorderedSnapshot,
	type SessionEvent,
	sessionStatusOf,
	threadIdOf,
} from "../protocol/index.ts";
import { SILENCE_MS } from "./remote-status.ts";

const MAX_WAIT_MS = 60_000;

function partialText(event: SessionEvent) {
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
	return snapshotFingerprint({ ...event, content: masked });
}

/** 历史可能领先于同一订阅的后续帧。实时流追平或改写后，恢复按流内顺序更新。 */
export function catchUpLiveText(ahead: Map<string, SessionEvent>, event: SessionEvent) {
	if (!event.event_id) return event;
	const baseline = ahead.get(event.event_id);
	if (!baseline) return event;
	const a = partialText(baseline);
	const b = partialText(event);
	if (a && b && a !== b && a.startsWith(b) && withoutLastText(baseline) === withoutLastText(event)) return baseline;
	ahead.delete(event.event_id);
	return event;
}

/** 只为展示选择累计正文，无法判定顺序时保留整份可见历史，等待明确完成。 */
export function reconcileChatSnapshots(history: SessionEvent[], pending: SnapshotUpdate[], visible: SessionEvent[]) {
	const waiting = new Map<string, SessionEvent>();
	const ahead = new Map<string, SessionEvent>();
	for (const event of history) if (event.event_id && partialText(event)) ahead.set(event.event_id, event);
	for (const { event } of pending) if (event.event_id) ahead.delete(event.event_id);
	function resolve(previous: SessionEvent, incoming: SessionEvent) {
		const a = partialText(previous);
		const b = partialText(incoming);
		if (previous.event_id && a && b && a !== b && withoutLastText(previous) === withoutLastText(incoming)) {
			if (b.startsWith(a)) return incoming;
			if (a.startsWith(b)) {
				ahead.set(previous.event_id, previous);
				return previous;
			}
			if (!waiting.has(previous.event_id)) waiting.set(previous.event_id, incoming);
			return previous;
		}
		return reconcileUnorderedSnapshot(previous, incoming);
	}

	const updates = mergeSnapshotUpdates(history, pending, resolve);
	if (visible.length) {
		// 原位替换最终候选，避免旧 HTTP 副本让正文回退，保持事件顺序和传输游标。
		const latest = new Map(updates.map((update) => [update.event.event_id, update]));
		for (const previous of visible) {
			const next = previous.event_id && latest.get(previous.event_id);
			if (next && next.event !== previous) next.event = resolve(previous, next.event);
		}
	}
	return { updates, waiting, ahead };
}

export function isMainSessionTerminal(event: SessionEvent) {
	return !threadIdOf(event) && isTerminalSessionStatus(sessionStatusOf(event));
}

/** 只为有歧义的正文延长静默窗口。心跳、重复内容和其他事件不能无限推迟补查。 */
export function waitForSnapshotProgress() {
	let finish!: () => void;
	const finished = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const deadline = setTimeout(finish, MAX_WAIT_MS);
	let quiet = setTimeout(finish, SILENCE_MS);
	return {
		finished,
		notify(waiting: Map<string, SessionEvent>, event?: SessionEvent) {
			if (!waiting.size || !event || isMainSessionTerminal(event)) return finish();
			if (!event.event_id) return;
			const previous = waiting.get(event.event_id);
			if (!previous) return;
			const text = partialText(event);
			if (!text || withoutLastText(previous) !== withoutLastText(event)) return finish();
			if (text === partialText(previous)) return;
			waiting.set(event.event_id, event);
			clearTimeout(quiet);
			quiet = setTimeout(finish, SILENCE_MS);
		},
		dispose() {
			clearTimeout(quiet);
			clearTimeout(deadline);
		},
	};
}
