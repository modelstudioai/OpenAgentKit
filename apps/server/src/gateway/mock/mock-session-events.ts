import { randomUUID } from "node:crypto";
import { mergeEventSnapshots, type SessionEvent } from "@openagentkit/sdk/protocol";
import type { ProviderGateway } from "../types.ts";

export function mockSessionUsage(turns: number) {
	return {
		input_tokens: turns * 120,
		output_tokens: turns * 80,
		cache_read_input_tokens: turns * 40,
		cache_creation_input_tokens: 0,
	};
}

/** 每次模拟调用只生成一次，实时流和历史快照使用同一身份与发生时间。 */
export function mockModelRequestEnd(model: string): SessionEvent {
	return {
		event_id: `evt_${randomUUID()}`,
		type: "model_request_end",
		created_at: new Date().toISOString(),
		metadata: { event_status: "completed" },
		content: [{ type: "data", data: { model, model_request_id: randomUUID(), ...mockSessionUsage(1) } }],
	};
}

export function latestEvents(events: SessionEvent[]) {
	const snapshots: SessionEvent[] = [];
	const positions = new Map<string, number>();
	for (const event of events) {
		const position = event.event_id ? positions.get(event.event_id) : undefined;
		if (position !== undefined) snapshots[position] = mergeEventSnapshots(snapshots[position], event);
		else {
			if (event.event_id) positions.set(event.event_id, snapshots.length);
			snapshots.push(event);
		}
	}
	return snapshots;
}

export function mockSessionEventPage(
	events: SessionEvent[],
	options: Parameters<ProviderGateway["listEvents"]>[1] = {},
) {
	const snapshots = latestEvents(events);
	const from = options.createdAtGte ? Date.parse(options.createdAtGte) : -Infinity;
	const to = options.createdAtLt ? Date.parse(options.createdAtLt) : Infinity;
	const filtered = snapshots.filter((event) => {
		if (options.types?.length && !options.types.includes(event.type)) return false;
		if (!options.createdAtGte && !options.createdAtLt) return true;
		const time = Date.parse(event.created_at ?? "");
		return time >= from && time < to;
	});
	const start = options.pageToken
		? Math.max(0, Number(options.pageToken.slice(5)))
		: options.afterId
			? filtered.findIndex((event) => event.event_id === options.afterId) + 1
			: 0;
	const end = start + (options.limit ?? 100);
	return {
		events: filtered.slice(start, end),
		next_page_token: end < filtered.length ? `page:${end}` : null,
	};
}
