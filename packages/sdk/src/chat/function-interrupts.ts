import { isDirectLocalTool } from "../protocol/direct-local-tools.ts";
import {
	createMainTurnTracker,
	eventDataOf,
	interruptThreadOf,
	type SessionEvent,
	threadIdOf,
} from "../protocol/events.ts";

type Pending = Map<string, { id: string; thread?: string }>;

function updatePending(pending: Pending, event: SessionEvent) {
	const thread = threadIdOf(event);
	if (event.type !== "function_call" && event.type !== "function_call_output") return;
	const data = eventDataOf(event);
	if (typeof data?.call_id !== "string") return;
	const key = JSON.stringify([thread, data.call_id]);
	if (event.type === "function_call_output") pending.delete(key);
	else if (
		event.event_id &&
		(data.name === "kit_local_call" || data.name === "kit_local_catalog" || isDirectLocalTool(data.name))
	)
		pending.set(key, { id: event.event_id, thread });
}

/** 保留已中断的请求事件身份，供跨过中间相位的实时批次和历史回放消费。 */
export function interruptedLocalRequests(entries: readonly { event: SessionEvent }[]): readonly string[] {
	const pending: Pending = new Map();
	const interrupted = new Set<string>();
	const turns = createMainTurnTracker();
	for (const { event } of entries) {
		if (turns.observe(event)) pending.clear();
		if (event.type !== "interrupt") {
			updatePending(pending, event);
			continue;
		}
		const target = interruptThreadOf(event);
		for (const [key, call] of pending) {
			if (target && call.thread !== target) continue;
			interrupted.add(call.id);
			pending.delete(key);
		}
	}
	return [...interrupted];
}
