import {
	eventDataOf,
	interruptThreadOf,
	type SessionEvent,
	threadIdOf,
	toolIdentityConflict,
} from "../protocol/events.ts";
import type { LocalToolCall, LocalToolOutput } from "../protocol/local-tools.ts";
import { parseToolArguments } from "../protocol/write-target.ts";
import type { KitClient } from "../providers/kit/client.ts";

// JSON 对象键顺序在 Provider 往返后可能变化。
export function canonical(value: unknown): string {
	return JSON.stringify(value, (_key, v: unknown) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
			: v,
	);
}

export type SavedResult = { turnEventId?: string; call: LocalToolCall; result: LocalToolOutput };

function thread(event: SessionEvent) {
	const { thread_id, session_thread_id } = event.metadata ?? {};
	if (thread_id != null && session_thread_id != null && thread_id !== session_thread_id) return null;
	return thread_id ?? session_thread_id ?? "thrd_main";
}

function matchesRequest(event: SessionEvent, call: LocalToolCall) {
	const data = eventDataOf(event);
	if (
		event.event_id !== call.request_event_id ||
		event.role !== "assistant" ||
		event.is_error ||
		event.metadata?.is_error ||
		data?.is_error
	)
		return false;
	const args = parseToolArguments(data?.arguments);
	// SDK 执行扩展时已解包，历史保留 kit_local_call 的原请求。
	const expected =
		data?.name === "kit_local_call" && call.name !== "kit_local_call"
			? { name: call.name, arguments: call.arguments }
			: data?.name === call.name
				? call.arguments
				: undefined;
	return !!args && canonical(args) === canonical(expected);
}

function interrupted(event: SessionEvent, owner: string) {
	if (event.type === "message") return event.role === "user" && !threadIdOf(event);
	if (event.type !== "interrupt") return false;
	const target = interruptThreadOf(event);
	return !target || target === owner;
}

function matchesOutput(event: SessionEvent, saved: SavedResult) {
	const data = eventDataOf(event);
	const failed = !!(event.is_error || event.metadata?.is_error || data?.is_error);
	return (
		event.role === "tool" &&
		failed === saved.result.is_error &&
		data?.output === saved.result.output &&
		event.event_id !== saved.call.request_event_id
	);
}

function related(event: SessionEvent, call: LocalToolCall, owner: string) {
	return (
		(event.type === "function_call" || event.type === "function_call_output") &&
		eventDataOf(event)?.call_id === call.call_id &&
		thread(event) === owner
	);
}
function complete(event: SessionEvent) {
	const status = event.metadata?.event_status;
	return (
		!!event.event_id &&
		(status == null || status === "completed") &&
		event.content?.length === 1 &&
		event.content[0]?.type === "data"
	);
}
function isTurnStart(event: SessionEvent) {
	const status = event.metadata?.event_status;
	return (
		event.type === "message" &&
		event.role === "user" &&
		!threadIdOf(event) &&
		!event.is_error &&
		!event.metadata?.is_error &&
		(status == null || status === "completed")
	);
}

function conflictingCall(event: SessionEvent, call: LocalToolCall) {
	return (
		toolIdentityConflict(event) &&
		(eventDataOf(event)?.call_id === call.call_id || event.metadata?.call_id === call.call_id)
	);
}
function receiptCheck(saved: SavedResult) {
	const { call } = saved;
	const owner = call.session_thread_id ?? "thrd_main";
	let anchored = false;
	let requested = false;
	let received: string | undefined;
	function accept(event: SessionEvent) {
		// 不同历史来源对 after_id 的包含关系不同。只在人工对账时从首页定位原始用户事件。
		if (!anchored) {
			if (event.event_id !== saved.turnEventId) return true;
			anchored = isTurnStart(event);
			return anchored;
		}
		return acceptAction(event);
	}
	function acceptAction(event: SessionEvent) {
		if (interrupted(event, owner) || conflictingCall(event, call)) return false;
		if (!related(event, call, owner)) return true;
		if (!complete(event)) return false;
		if (event.type === "function_call") {
			requested = !requested && matchesRequest(event, call);
			return requested;
		}
		if (!requested || received || !matchesOutput(event, saved)) return false;
		received = event.event_id;
		return true;
	}
	return { accept, receipt: () => received };
}

/** 从本轮消息之后按顺序核对请求和输出。只有唯一、完整且与原结果相同的回执才可恢复。 */
export async function confirmedLocalReceipt(
	client: Partial<Pick<KitClient, "listEvents">>,
	id: string,
	saved: SavedResult,
	signal: AbortSignal,
) {
	if (!client.listEvents || !saved.turnEventId) return;
	const check = receiptCheck(saved);
	const seen = new Set<string>();
	let pageToken: string | undefined;
	do {
		const page = await client.listEvents(id, {
			signal,
			limit: 100,
			...(pageToken ? { pageToken } : {}),
		});
		signal.throwIfAborted();
		if (!page.data.every(check.accept)) return;
		pageToken = page.next_page_token ?? undefined;
		if (pageToken != null && (typeof pageToken !== "string" || !pageToken || seen.has(pageToken))) return;
		if (pageToken) seen.add(pageToken);
	} while (pageToken);
	return check.receipt();
}
