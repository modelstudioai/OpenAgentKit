import { eventDataOf } from "@openagentkit/sdk/protocol";
import { setDefaultFetch, type UsageTrendRequest } from "@openagentpack/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sessionUsageFromAttributes } from "../src/gateway/bailian/session-usage.ts";
import { createMockGateway, createSdkGateway } from "../src/module/gateways.ts";

const gateway = () =>
	createSdkGateway({ apiKey: "sk-usage-unit-test", baseUrl: "https://provider.example.test/api/v1/agentstudio" });

afterEach(() => {
	setDefaultFetch(fetch);
	vi.useRealTimers();
});

describe("会话累计用量 HTTP 合同（合成 Provider 响应，不是 Cloud 录制）", () => {
	it.each([
		{
			usage: { input_tokens: 120, output_tokens: 80, cache_read_input_tokens: 40, cache_creation_input_tokens: 0 },
			stats: { active_seconds: 1.5, duration_seconds: 12.25 },
		},
		{
			usage: { inputTokens: 120, outputTokens: 80, cacheReadInputTokens: 40, cacheCreationInputTokens: 0 },
			stats: { activeSeconds: 1.5, durationSeconds: 12.25 },
		},
	])("公开 getSession.attributes 提取累计数值、保持秒单位与零，丢弃未知字段 %#", async (metrics) => {
		setDefaultFetch(async () =>
			Response.json({
				id: "session",
				status: "idle",
				...metrics,
				stop_reason: { type: "requires_action", pending_batch_id: "private-batch" },
				environment_variables: { secret: "sk-usage-unit-test" },
			}),
		);
		expect(await gateway().getSession("session")).toEqual({
			session_id: "session",
			status: "idle",
			usage: { input_tokens: 120, output_tokens: 80, cache_read_input_tokens: 40, cache_creation_input_tokens: 0 },
			stats: { active_seconds: 1.5, duration_seconds: 12.25 },
			stop_reason: { type: "requires_action" },
		});
	});

	it("缺失用量不补零；部分指标保留已知值，snake_case 的零优先于别名", async () => {
		setDefaultFetch(async () => Response.json({ id: "session", status: "idle" }));
		expect(await gateway().getSession("session")).toEqual({ session_id: "session", status: "idle" });
		setDefaultFetch(async () =>
			Response.json({ id: "session", status: "idle", usage: { input_tokens: 0, inputTokens: 100 } }),
		);
		expect((await gateway().getSession("session"))?.usage).toEqual({ input_tokens: 0 });
	});

	it.each(["12", -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("畸形计数 %s 明确失败而不生成可删除快照", (value) => {
		expect(() => sessionUsageFromAttributes({ usage: { input_tokens: value, output_tokens: 10 } })).toThrow(
			"会话用量数据无效，请稍后重试",
		);
	});

	it("只有真实 404 作为会话不存在，鉴权/限流/服务异常不吞错且不泄露响应正文", async () => {
		setDefaultFetch(async () => Response.json({ message: "sk-usage-unit-test" }, { status: 404 }));
		expect(await gateway().getSession("session")).toBeNull();
		for (const status of [401, 403, 429, 500]) {
			setDefaultFetch(async () => Response.json({ message: "sk-usage-unit-test" }, { status }));
			await expect(gateway().getSession("session")).rejects.toMatchObject({
				code: "provider_error",
				message: "获取会话详情失败，请稍后重试",
			});
		}
	});
});

it.each(["archive", "delete", "interrupt"] as const)("%s 的动作接口 404 需要会话详情确认", async (action) => {
	const sdk = gateway();
	const operations = {
		archive: {
			run: () => sdk.archiveSession("session"),
			request: "POST /sessions/session/archive",
			missing: "not_found",
		},
		delete: {
			run: () => sdk.deleteSession("session", { ignoreNotFound: true }),
			request: "DELETE /sessions/session",
			missing: undefined,
		},
		interrupt: {
			run: () => sdk.interrupt("session", { checkNotFound: true }),
			request: "POST /sessions/session/events",
			missing: "not_found",
		},
	};
	const operation = operations[action];
	for (const status of [200, 404, 503]) {
		const requests: string[] = [];
		setDefaultFetch(async (input, init) => {
			const method = init?.method ?? "GET";
			requests.push(`${method} ${new URL(String(input)).pathname.replace("/api/v1/agentstudio", "")}`);
			if (method !== "GET") return new Response("route not found", { status: 404 });
			return Response.json({ id: "session", status: "idle" }, { status });
		});
		if (status === 404) await expect(operation.run()).resolves.toBe(operation.missing);
		else await expect(operation.run()).rejects.toMatchObject({ code: "provider_error", retryable: true });
		expect(requests).toEqual([operation.request, "GET /sessions/session"]);
	}
});

it("严格删除和普通中断保留 404 响应，其他动作错误不触发会话核对", async () => {
	const sdk = gateway();
	const fetcher = vi.fn(async () => new Response("route not found", { status: 404 }));
	setDefaultFetch(fetcher);
	await expect(sdk.deleteSession("session")).rejects.toMatchObject({ statusCode: 404 });
	await expect(sdk.interrupt("session")).rejects.toMatchObject({ statusCode: 404 });
	expect(fetcher).toHaveBeenCalledTimes(2);

	setDefaultFetch(async () => Response.json({ id: "session", status: "archived" }));
	await expect(sdk.archiveSession("session")).resolves.toBe("archived");

	for (const status of [403, 503]) {
		const reject = vi.fn(async () => new Response(null, { status }));
		setDefaultFetch(reject);
		await expect(sdk.archiveSession("session")).rejects.toMatchObject({ statusCode: status });
		expect(reject).toHaveBeenCalledOnce();
	}
	setDefaultFetch(async () => {
		throw new TypeError("fetch failed");
	});
	await expect(sdk.archiveSession("session")).rejects.toThrow("fetch failed");
});

describe("MockGateway 累计用量与停止合同", () => {
	it("每轮模型调用只计一次，按事件时间左闭右开筛选并分页，重读保持同一身份", async () => {
		vi.useFakeTimers();
		const mock = createMockGateway();
		const { session_id: id } = await mock.createSession({ agentId: "agent" });
		const window = {
			types: ["model_request_end"],
			createdAtGte: "2026-10-28T00:00:00.000Z",
			createdAtLt: "2026-10-29T00:00:00.000Z",
			limit: 1,
		};
		for (const time of [
			"2026-10-27T23:59:00.000Z",
			window.createdAtGte,
			"2026-10-28T12:00:00.000Z",
			window.createdAtLt,
		]) {
			vi.setSystemTime(new Date(time));
			await mock.sendMessage(id, { text: "approval" });
			await mock.interrupt(id);
		}
		const first = await mock.listEvents(id, window);
		expect(first.events).toMatchObject([{ type: "model_request_end", created_at: window.createdAtGte }]);
		expect(first.next_page_token).toBeTruthy();
		const last = await mock.listEvents(id, { ...window, pageToken: first.next_page_token! });
		expect(last.events).toMatchObject([{ type: "model_request_end", created_at: "2026-10-28T12:00:00.000Z" }]);
		expect(last.next_page_token).toBeNull();
		expect(last.events[0]?.event_id).not.toEqual(first.events[0]?.event_id);
		for (const event of [...first.events, ...last.events]) {
			expect(event.event_id).toBeTruthy();
			expect(eventDataOf(event)).toMatchObject({ input_tokens: 120, output_tokens: 80 });
		}
		expect(await mock.listEvents(id, window)).toEqual(first);
	});

	it("从零开始，多轮累计、重复读取稳定，待审批与中断后状态分开", async () => {
		vi.useFakeTimers();
		const mock = createMockGateway();
		const { session_id: id } = await mock.createSession({ agentId: "agent" });
		expect((await mock.getSession(id))?.usage?.input_tokens).toBe(0);
		await mock.sendMessage(id, { text: "first" });
		await vi.runAllTimersAsync();
		const first = await mock.getSession(id);
		expect(first).toMatchObject({
			status: "idle",
			usage: { input_tokens: 120, output_tokens: 80 },
			stats: { active_seconds: 2, duration_seconds: 3 },
		});
		expect(await mock.getSession(id)).toEqual(first);
		await mock.sendMessage(id, { text: "approval" });
		expect(await mock.getSession(id)).toMatchObject({
			status: "idle",
			stop_reason: { type: "requires_action" },
			usage: { input_tokens: 240, output_tokens: 160 },
		});
		await mock.interrupt(id);
		expect(await mock.getSession(id)).toMatchObject({ status: "idle", stop_reason: { type: "interrupted" } });
	});

	it("中断已完成后，不再有等待中的工具/文件生成写入历史", async () => {
		vi.useFakeTimers();
		const mock = createMockGateway();
		const { session_id: id } = await mock.createSession({ agentId: "agent" });
		await mock.sendMessage(id, { text: "artifact" });
		await vi.advanceTimersByTimeAsync(165);
		await mock.interrupt(id);
		const stopped = await mock.listEvents(id);
		await vi.runAllTimersAsync();
		expect(await mock.listEvents(id)).toEqual(stopped);
	});
});

describe("MockGateway 用量趋势合同", () => {
	const day = (start: string, end: string): UsageTrendRequest["time_range"] => ({ start_time: start, end_time: end });

	it("内存来源按 UTC+8 天分桶：缺省粒度 day，窗口内单点携带演示指标，无匹配智能体与窗口外省略", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-11-17T10:30:00+08:00"));
		const mock = createMockGateway();
		const { session_id: id } = await mock.createSession({ agentId: "agent_mock_assistant" });
		await mock.sendMessage(id, { text: "first" });
		await vi.runAllTimersAsync();
		const trend = await mock.getUsageTrend({
			dimension: "workspace",
			time_range: day("2026-11-17T00:00:00+08:00", "2026-11-18T00:00:00+08:00"),
		});
		expect(trend.data.granularity).toBe("day");
		expect(trend.data.query_range).toEqual(day("2026-11-17T00:00:00+08:00", "2026-11-18T00:00:00+08:00"));
		expect(trend.data.has_more).toBe(false);
		expect(trend.data.next_page_token).toBeNull();
		expect(trend.data.points).toHaveLength(1);
		expect(trend.data.points[0]).toMatchObject({
			start_time: "2026-11-17T00:00:00+08:00",
			end_time: "2026-11-18T00:00:00+08:00",
			usage: {
				total: {
					input_tokens: { value: 120, unit: "tokens" },
					total_tokens: { value: 200, unit: "tokens" },
					model_call_count: { value: 1, unit: "count" },
				},
			},
		});
		const otherAgent = await mock.getUsageTrend({
			dimension: "agent",
			agent_id: "agent_designer",
			time_range: day("2026-11-17T00:00:00+08:00", "2026-11-18T00:00:00+08:00"),
		});
		expect(otherAgent.data.points).toEqual([]);
		expect(otherAgent.data.data_updated_at).toBeNull();
		const outside = await mock.getUsageTrend({
			dimension: "workspace",
			time_range: day("2026-11-01T00:00:00+08:00", "2026-11-02T00:00:00+08:00"),
		});
		expect(outside.data.points).toEqual([]);
	});

	it("账本来源按 UTC 小时行重分桶到 UTC+8 天桶，agent 维度按 remote_agent_id 过滤", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-11-17T12:00:00+08:00"));
		const mock = createMockGateway({
			telemetry: {
				byAgent: async () => new Map(),
				bySession: async () => null,
				byAgentHour: async () => [
					{
						agent_key: "agent-a",
						hour: "2026-11-16T17",
						sessions: 1,
						input_tokens: 10,
						output_tokens: 5,
						cache_read_tokens: 0,
						cache_creation_tokens: 0,
					},
				],
			},
		});
		const trend = await mock.getUsageTrend({
			dimension: "workspace",
			time_range: day("2026-11-17T00:00:00+08:00", "2026-11-18T00:00:00+08:00"),
		});
		expect(trend.data.points).toHaveLength(1);
		expect(trend.data.points[0]).toMatchObject({
			start_time: "2026-11-17T00:00:00+08:00",
			usage: {
				total: {
					input_tokens: { value: 10, unit: "tokens" },
					model_call_count: { value: 1, unit: "count" },
				},
			},
		});
		const filtered = await mock.getUsageTrend({
			dimension: "agent",
			agent_id: "agent-b",
			time_range: day("2026-11-17T00:00:00+08:00", "2026-11-18T00:00:00+08:00"),
		});
		expect(filtered.data.points).toEqual([]);
	});
});
