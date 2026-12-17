import type { SessionEvent } from "@openagentkit/sdk/protocol";
import { describe, expect, it, vi } from "vitest";
import type { ProviderGateway } from "../src/gateway/types.ts";
import { UsageEventsService } from "../src/service/shared/usage/usage-events.ts";

const from = "2026-12-31T15:59:59.000Z";
const to = "2026-12-31T16:00:01.000Z";

function end(id: string, at: string, input = 120, output = 80): SessionEvent {
	return {
		type: "model_request_end",
		event_id: id,
		created_at: at,
		content: [
			{
				type: "data",
				data: { input_tokens: input, output_tokens: output, cache_read_input_tokens: 40 },
			},
		],
	};
}

function setup() {
	const listEvents = vi.fn<ProviderGateway["listEvents"]>();
	const service = new UsageEventsService({ listEvents }, 1_000);
	return { listEvents, service };
}

describe("模型调用用量补采", () => {
	it("跨北京零点逐次归账，空页继续翻页，重叠事件与实时路径幂等且不额外计入缓存", async () => {
		const { service, listEvents } = setup();
		const first = end("first", from);
		const second = end("second", "2027-01-01T00:00:00+08:00", 0, 3);
		listEvents
			.mockResolvedValueOnce({
				events: [end("outside", "2026-12-31T15:59:58.999999Z"), first],
				next_page_token: "opaque/+==",
			})
			.mockResolvedValueOnce({ events: [], next_page_token: "last" })
			.mockResolvedValueOnce({
				events: [end("first", "2026-12-31T23:59:59+08:00"), { type: "message" }, second, end("after", to)],
				next_page_token: null,
			});
		const result = await service.read("session", from, to);
		expect(result).toEqual([
			{ day: "2026-12-31", key: expect.stringMatching(/^[a-f0-9]{64}$/), input: 120, output: 80, occurredAt: from },
			{ day: "2027-01-01", key: expect.any(String), input: 0, output: 3, occurredAt: "2026-12-31T16:00:00.000Z" },
		]);
		expect(result[0]).toEqual(service.parse("session", first));
		expect(result[1]?.key).not.toBe(service.parse("another", second).key);
		expect(listEvents.mock.calls.map(([, options]) => options?.pageToken)).toEqual([undefined, "opaque/+==", "last"]);
		for (const [, options] of listEvents.mock.calls)
			expect(options).toMatchObject({ types: ["model_request_end"], createdAtGte: from, createdAtLt: to });
	});

	it("缺少可靠事件身份、发生时间或计数时不能编造用量", () => {
		const { service } = setup();
		const events = [
			end("", from),
			end("synthetic:model_request_end:xyz", from),
			end("time", "2026-12-31T16:00:00"),
			end("time", "2026-02-30T12:00:00Z"),
			{ ...end("missing", from), content: [{ type: "data", data: { input_tokens: 50 } }] },
			end("negative", from, -1),
			end("fraction", from, 10, 0.5),
			end("unsafe", from, Number.MAX_SAFE_INTEGER, 1),
		];
		for (const event of events) expect(() => service.parse("session", event)).toThrow();
	});

	it("同一事件 ID 返回矛盾计数时整窗失败", async () => {
		const { service, listEvents } = setup();
		listEvents
			.mockResolvedValueOnce({ events: [end("repeat", from)], next_page_token: "more" })
			.mockResolvedValueOnce({ events: [end("repeat", from, 5)], next_page_token: null });
		await expect(service.read("session", from, to)).rejects.toThrow("用量记录冲突");
	});

	it.each(["", "more"])("缺失或重复分页游标 %j 不能返回部分用量", async (token) => {
		const { service, listEvents } = setup();
		listEvents
			.mockResolvedValueOnce({ events: [end("valid", from)], next_page_token: "more" })
			.mockResolvedValueOnce({ events: [], next_page_token: token });
		await expect(service.read("session", from, to)).rejects.toThrow("分页游标无效");
	});

	it("整窗共享超时预算，后续页无响应也能中止且不返回首页计数", async () => {
		vi.useFakeTimers();
		try {
			const { service, listEvents } = setup();
			listEvents
				.mockImplementationOnce(async () => {
					await new Promise((resolve) => setTimeout(resolve, 700));
					return { events: [end("valid", from)], next_page_token: "more" };
				})
				.mockImplementationOnce(() => new Promise(() => {}));
			const assertion = expect(service.read("session", from, to)).rejects.toThrow("查询超时");
			await vi.advanceTimersByTimeAsync(1_000);
			await assertion;
			expect(listEvents.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});
});
