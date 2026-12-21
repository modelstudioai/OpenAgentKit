import type { SessionEvent } from "@openagentkit/sdk/protocol";
import { setDefaultFetch } from "@openagentpack/sdk";
import { describe, expect, it, vi } from "vitest";
import type { ProviderGateway } from "../src/gateway/types.ts";
import { createSdkGateway } from "../src/module/gateways.ts";
import { UsageDurationEventsService } from "../src/service/shared/usage/usage-duration-events.ts";

const from = "2026-10-31T15:00:00.000Z";
const to = "2026-10-31T17:00:00.000Z";
const midnight = Date.parse("2026-11-01T00:00:00+08:00");

function usage(start: number, end: number) {
	return { runtime_start_ms: start, runtime_end_ms: end, runtime_ms: end - start };
}

function status(
	id: string,
	turn: unknown,
	options: { state?: string; at?: string; reason?: string } = {},
): SessionEvent {
	return {
		event_id: id,
		type: "session_status",
		created_at: options.at ?? new Date(midnight + 10000).toISOString(),
		content: [
			{
				type: "data",
				data: {
					session_status: options.state ?? "idle",
					stop_reason: { type: options.reason ?? "end_turn" },
					turn_usage: turn,
				},
			},
		],
	};
}

function setup() {
	const listEvents = vi.fn<ProviderGateway["listEvents"]>();
	return { listEvents, service: new UsageDurationEventsService({ listEvents }, 1000) };
}

describe("会话运行段计量", () => {
	it("按北京时间拆分毫秒，审批前后分别计量，重连和历史分页共用运行段身份", async () => {
		const { service, listEvents } = setup();
		const pause = status("approval", usage(midnight - 20001, midnight + 10000), { reason: "requires_action" });
		const terminated = status("after", usage(midnight + 610000, midnight + 630001), {
			state: "terminated",
			at: new Date(midnight + 630001).toISOString(),
		});
		const replay = { ...pause, event_id: "replayed" };
		listEvents
			.mockResolvedValueOnce({
				events: [pause, status("after", undefined, { state: "terminated", at: terminated.created_at })],
				next_page_token: "opaque/+==",
			})
			.mockResolvedValueOnce({ events: [], next_page_token: "last" })
			.mockResolvedValueOnce({
				events: [
					{ ...pause, type: "thread_status" },
					// session_status 始终属于会话，即使携带 thread_id 也要与正式段去重。
					{ ...pause, event_id: "session-with-thread", metadata: { thread_id: "sthr_other" } },
					replay,
					status("approval", undefined, { reason: "requires_action" }),
					terminated,
					status("before", undefined, { at: "2026-10-31T14:59:59Z" }),
					status("outside", undefined, { at: to }),
				],
				next_page_token: null,
			});
		const { segments, missing } = await service.read("session", from, to);
		expect(missing).toEqual([]);
		expect(segments).toEqual([service.parse("session", pause), service.parse("session", terminated)]);
		expect(segments[0]?.key).not.toBe(service.parse("other", pause)?.key);
		expect(segments[0]?.key).toBe(service.parse("session", replay)?.key);
		expect(service.split(segments[0]!)).toEqual(
			new Map([
				["2026-10-31", 20001],
				["2026-11-01", 10000],
			]),
		);
		expect(service.split(segments[1]!)).toEqual(new Map([["2026-11-01", 20001]]));
		expect(listEvents.mock.calls.map(([, options]) => options?.pageToken)).toEqual([undefined, "opaque/+==", "last"]);
		for (const [, options] of listEvents.mock.calls)
			expect(options).toMatchObject({ types: ["session_status"], createdAtGte: from, createdAtLt: to });
	});

	it("起止相等是正式零时长，缺失及异常字段保留缺口，不按状态时间差估算", async () => {
		const { service, listEvents } = setup();
		const zero = status("zero", usage(midnight, midnight));
		const valid = service.parse("session", zero)!;
		expect(valid.runtimeMs).toBe(0);
		expect(service.split(valid).size).toBe(0);
		const missing = status("missing", undefined, { at: from });
		const invalid = status("bad", { ...usage(midnight, midnight + 1200), runtime_ms: 1300 });
		const running = { ...status("running", undefined, { state: "running" }), created_at: undefined };
		listEvents.mockResolvedValueOnce({ events: [running, zero, missing, invalid], next_page_token: null });
		expect(await service.read("s", from, to)).toEqual({
			segments: [service.parse("s", zero)],
			missing: [Date.parse(from), Date.parse(invalid.created_at!)],
		});
		for (const turn of [
			usage(midnight, midnight - 1),
			usage(-1, 1),
			usage(midnight, midnight + 0.5),
			{ runtime_ms: 10 },
			{ ...usage(midnight, midnight + 1000), runtime_ms: "1000" },
			usage(0, Number.MAX_SAFE_INTEGER + 1),
		])
			expect(service.parse("s", status("invalid", turn))).toBeNull();
	});

	it("恰在零点结束不计入次日，连续运行跨多天时保留全部整日", () => {
		const { service } = setup();
		const day = 86400000;
		const segment = service.parse("s", status("days", usage(midnight - day - 1, midnight)))!;
		expect(service.split(segment)).toEqual(
			new Map([
				["2026-10-30", 1],
				["2026-10-31", day],
			]),
		);
	});

	it("互相重叠的运行段不能重复计入同一会话", async () => {
		const { service, listEvents } = setup();
		listEvents.mockResolvedValueOnce({
			events: [status("a", usage(midnight, midnight + 10)), status("b", usage(midnight + 9, midnight + 20))],
			next_page_token: null,
		});
		await expect(service.read("s", from, to)).rejects.toThrow("运行段存在重叠");
	});

	it("实际 SDK 和 Gateway 从 SSE 与历史快照传递相同的 turn_usage", async () => {
		const segment = usage(midnight - 500, midnight + 3459);
		const fixture = status("example", segment);
		const frame = {
			object: "message",
			id: fixture.event_id,
			type: fixture.type,
			status: "completed",
			created_at: fixture.created_at,
			content: fixture.content,
		};
		const gateway = createSdkGateway({
			apiKey: "sk-unit-test-credential",
			baseUrl: "https://provider.example.test/api/v1/agentstudio",
		});
		const service = new UsageDurationEventsService(gateway, 1000);
		const abort = new AbortController();
		setDefaultFetch(async (url) => {
			if (String(url).includes("/events/stream"))
				return new Response(`event: message\ndata: ${JSON.stringify(frame)}\n\n`, {
					headers: { "content-type": "text/event-stream" },
				});
			return Response.json({ data: [frame], has_more: false });
		});
		try {
			const { segments } = await service.read("session", from, to);
			expect(segments).toMatchObject([{ runtimeMs: 3959, startMs: midnight - 500, endMs: midnight + 3459 }]);
			const stream = gateway.streamEvents("session", { signal: abort.signal })[Symbol.asyncIterator]();
			try {
				const first = await stream.next();
				expect(first.done).toBeFalsy();
				expect(service.parse("session", first.value)).toEqual(segments[0]);
			} finally {
				abort.abort();
				await stream.return?.();
			}
		} finally {
			setDefaultFetch(fetch);
		}
	});
});
