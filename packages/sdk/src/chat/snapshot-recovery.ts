import { partialText } from "../protocol/chat-events.ts";
import type { SnapshotUpdate } from "../protocol/event-snapshots.ts";
import {
	isTerminalSessionStatus,
	mergeChatEvent,
	reconcileChatPartial,
	type SessionEvent,
	sessionStatusOf,
	snapshotConflict,
	threadIdOf,
} from "../protocol/index.ts";
import { SILENCE_MS } from "./remote-status.ts";

const MAX_WAIT_MS = 60_000;

function trailsBaseline(baseline: SessionEvent, event: SessionEvent) {
	return reconcileChatPartial(event, baseline).event !== event;
}

/** 历史可能领先于同一订阅的后续帧。实时流追平或改写后，恢复按流内顺序更新。 */
export function catchUpLiveText(ahead: Map<string, SessionEvent>, event: SessionEvent) {
	if (!event.event_id) return event;
	const baseline = ahead.get(event.event_id);
	if (!baseline) return event;
	if (trailsBaseline(baseline, event)) return baseline;
	ahead.delete(event.event_id);
	return event;
}

/** 每一页到达时已经收到的 SSE 条数。仅用于本次合并，不充当业务版本或重连游标。 */
export interface HistoryPage {
	data: SessionEvent[];
	streamOffset: number;
}

/** 按历史页保留首次出现的位置。仅在 SSE 中出现的事件仍按流内顺序重放。 */
function historyAnchors(pages: HistoryPage[]) {
	const updates: SnapshotUpdate[] = [];
	const anchors = new Map<string, SnapshotUpdate>();
	for (const { data } of pages) {
		for (const event of data) {
			if (event.event_id && anchors.has(event.event_id)) continue;
			const slot = { event };
			if (event.event_id) anchors.set(event.event_id, slot);
			updates.push(slot);
		}
	}
	return { updates, anchors };
}

// 在收到空完成帧之前就保护较长正文。流内的后续改写只与另一来源的进度比较。
function trackPartials(visible: SessionEvent[] = []) {
	const history = new Map<string, SessionEvent>();
	const live = new Map<string, SessionEvent>();
	for (const event of visible) {
		if (event.event_id && partialText(event)) history.set(event.event_id, event);
	}
	function observe(event: SessionEvent, stream: boolean) {
		const id = event.event_id;
		if (!id || !partialText(event)) return event;
		const source = stream ? live : history;
		source.set(id, event);
		const other = (stream ? history : live).get(id);
		return other && trailsBaseline(other, event) ? { ...event, content: other.content } : event;
	}
	return { history, live, observe };
}

export function mergeChatPages(pages: HistoryPage[], pending: SnapshotUpdate[], partials = trackPartials()) {
	const { updates, anchors } = historyAnchors(pages);
	// 实时短前缀与仅完成帧可能都先于第一页到达。先记下可比较的历史正文，
	// 不改变实际应用各帧的顺序，明确给出的终稿仍可缩短。
	for (const [id, slot] of anchors) {
		if (!partials.history.has(id) && partialText(slot.event)) partials.history.set(id, slot.event);
	}
	const seen = new Set<string>();
	function apply(update: SnapshotUpdate, stream: boolean) {
		const incoming = partials.observe(update.event, stream);
		const id = incoming.event_id;
		const slot = id && anchors.get(id);
		if (!slot || !id) {
			if (stream) updates.push({ ...update, event: incoming });
			return;
		}
		const previous = seen.has(id) ? slot.event : undefined;
		const event = mergeChatEvent(previous, incoming);
		seen.add(id);
		// 同 ID 状态变化需要在原有消息之后被观察到。store 在原槽更新，并记录本次观察次序。
		if (previous && event.type === "session_status" && sessionStatusOf(previous) !== sessionStatusOf(event)) {
			const change = { ...update, event };
			anchors.set(id, change);
			updates.push(change);
			return;
		}
		slot.event = event;
		if (update.cursor) slot.cursor = update.cursor;
	}
	// 每页只保存一个流位置。首屏展示时不消费缓冲区，ready 后才交错重放。
	let offset = 0;
	function drain(until: number) {
		while (offset < until && offset < pending.length) apply(pending[offset++]!, true);
	}
	for (const page of pages) {
		drain(page.streamOffset);
		for (const event of page.data) apply({ event }, false);
	}
	drain(pending.length);
	return updates;
}

/** 仅比较各来源最后一份生成中的累计正文，不让已被后续帧修正的中间结果触发等待。 */
function selectPartial(current: SessionEvent, candidate: SessionEvent | undefined, waiting: Map<string, SessionEvent>) {
	if (!current.event_id || !candidate) return current;
	const result = reconcileChatPartial(current, candidate);
	if (result.status === "incompatible") throw snapshotConflict();
	if (result.status === "pending") waiting.set(current.event_id, candidate);
	return result.event;
}

export function reconcileChatSnapshots(pages: HistoryPage[], pending: SnapshotUpdate[], visible: SessionEvent[]) {
	const waiting = new Map<string, SessionEvent>();
	const ahead = new Map<string, SessionEvent>();
	const partials = trackPartials(visible);
	const updates = mergeChatPages(pages, pending, partials);
	const latest = new Map(updates.map((update) => [update.event.event_id, update]));
	const { history, live } = partials;
	for (const previous of visible) {
		const slot = previous.event_id && latest.get(previous.event_id);
		if (!slot || previous === slot.event) continue;
		slot.event = selectPartial(mergeChatEvent(previous, slot.event), previous, waiting);
	}
	for (const [id, slot] of latest) {
		if (!id || !partialText(slot.event)) continue;
		const stream = live.get(id);
		slot.event = selectPartial(slot.event, history.get(id), waiting);
		slot.event = selectPartial(slot.event, stream, waiting);
		// 等待期以真实流进度计时。流已追平时，后续合法改写（包括缩短）直接生效。
		if (stream && waiting.has(id)) waiting.set(id, stream);
		if (!stream || partialText(slot.event) !== partialText(stream)) ahead.set(id, slot.event);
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
			if (!text || reconcileChatPartial(previous, event).status === "incompatible") return finish();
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
