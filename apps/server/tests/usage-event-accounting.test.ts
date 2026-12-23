import type { SessionEvent } from "@openagentkit/sdk/protocol";
import { describe, expect, it, vi } from "vitest";
import { openDatabase } from "../src/store/db.ts";
import { cleanup, entryId, listing, setup, unlimited } from "./helpers/usage-scenario.ts";

const cutover = "2026-10-01T16:00:00.000Z";
function charge(id: string, at: string, input: number, output = 0): SessionEvent {
	return {
		event_id: id,
		created_at: at,
		type: "model_request_end",
		content: [{ type: "data", data: { input_tokens: input, output_tokens: output, cache_read_input_tokens: input } }],
	};
}

describe("模型调用事件计量", () => {
	it("不打开用量页也在北京零点复核昨日已结会话，迟到事件只计入上月，连续两天准时执行", async () => {
		const f = await setup(cutover);
		f.time("2026-10-31T15:20:00Z");
		await f.run("october");
		f.complete("s", 0, 0, 0);
		const stream = f.make();
		stream.enqueueUsage("s");
		await stream.onModuleDestroy();
		expect((await f.store.session("s"))?.sync_pending).toBe(0);

		// 终态先到，累计值和事件稍后才可见。全程只读本地账本，不能由 member() 触发补采。
		f.events.get("s")!.push(charge("delayed", "2026-10-31T15:20:00Z", 13900000, 50000));
		f.complete("s", 13900000, 50000, 30);
		f.get.mockClear();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			f.time("2026-10-31T15:59:59Z");
			await f.service.onModuleInit();
			await vi.advanceTimersByTimeAsync(0);
			f.time("2026-10-31T15:59:59.999Z");
			await vi.advanceTimersByTimeAsync(999);
			expect(f.get).not.toHaveBeenCalled();
			f.time("2026-10-31T16:00:00Z");
			await vi.advanceTimersByTimeAsync(1);
			expect(f.get.mock.calls).toEqual([["s"]]);
			expect(await f.store.memberDayTotals("member_a", "2026-10-31")).toMatchObject({
				tokens: 13950000,
				active_seconds: 30,
			});
			expect((await f.store.totals("member_a", "2026-11")).tokens).toBe(0);

			await f.session("next");
			await f.run("november", "next");
			f.events.get("next")!.push(charge("after", "2026-11-01T10:00:00Z", 120, 80));
			f.complete("next");
			f.get.mockClear();
			f.time("2026-11-01T16:00:00Z");
			await vi.advanceTimersByTimeAsync(86_400_000);
			expect(f.get.mock.calls).toEqual([["next"]]);
			expect((await f.store.memberDayTotals("member_a", "2026-11-01")).tokens).toBe(200);
		} finally {
			await f.service.onModuleDestroy();
			vi.useRealTimers();
		}
	});

	it("紧邻零点结束时累计值和事件均滞后，首次读数相符仍会在五分钟后复核一次", async () => {
		const f = await setup(cutover);
		f.time("2026-10-20T15:59:58Z");
		await f.run("last");
		f.time("2026-10-20T15:59:59Z");
		f.complete("s", 0, 0, 0);
		const stream = f.make();
		stream.enqueueUsage("s");
		await stream.onModuleDestroy();
		f.get.mockClear();
		vi.mocked(f.gateway.listEvents).mockClear();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			await f.service.onModuleInit();
			await vi.advanceTimersByTimeAsync(0);
			f.time("2026-10-20T16:00:00Z");
			await vi.advanceTimersByTimeAsync(1_000);
			expect(f.get).toHaveBeenCalledTimes(1);
			expect(f.gateway.listEvents).not.toHaveBeenCalled();
			f.complete();
			f.events.get("s")!.push(charge("delayed", "2026-10-20T15:59:58Z", 120, 80));
			f.time("2026-10-20T16:05:00Z");
			await vi.advanceTimersByTimeAsync(300_000);
			expect((await f.store.memberDayTotals("member_a", "2026-10-20")).tokens).toBe(200);
			f.time("2026-10-20T16:10:00Z");
			await vi.advanceTimersByTimeAsync(300_000);
			expect(f.get).toHaveBeenCalledTimes(2);
		} finally {
			await f.service.onModuleDestroy();
			vi.useRealTimers();
		}
	});

	it("服务错过零点后启动补查昨日，累计值缺失及超时不影响新月，恢复后重启跳过已结会话", async () => {
		const f = await setup(cutover);
		f.time("2026-10-31T15:00:00Z");
		await f.run("oct");
		f.events.get("s")!.push(charge("oct", "2026-10-31T15:01:00Z", 120, 80));
		f.complete();
		f.time("2026-10-31T15:02:00Z");
		f.service.enqueueUsage("s");
		await f.service.onModuleDestroy();
		expect((await f.store.session("s"))?.sync_pending).toBe(0);
		f.get.mockClear();
		f.get.mockResolvedValueOnce({ ...f.details.get("s")!, usage: {} }).mockRejectedValueOnce(new Error("timeout"));
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const restarted = f.make();
		try {
			f.time("2026-10-31T16:10:00Z");
			await restarted.onModuleInit();
			await vi.advanceTimersByTimeAsync(0);
			f.time("2026-10-31T16:15:00Z");
			await vi.advanceTimersByTimeAsync(300_000);
			expect(f.get).toHaveBeenCalledTimes(2);
			expect(await f.store.session("s")).toMatchObject({
				sync_pending: 1,
				gap_from: "2026-10-31",
				gap_until: "2026-10-31",
			});
		} finally {
			await restarted.onModuleDestroy();
			vi.useRealTimers();
		}
		for (let i = 0; i < 2; i++) {
			const service = f.make();
			try {
				await service.onModuleInit();
				await vi.waitFor(async () => expect((await f.store.session("s"))?.sync_pending).toBe(0));
			} finally {
				await service.onModuleDestroy();
			}
		}
		expect(f.get).toHaveBeenCalledTimes(3);
		expect((await f.store.totals("member_a", "2026-10")).tokens).toBe(200);
	});

	it("跨零点历史暂缺时保留待补采，五分钟后只补原日，不重发消息或重复计量", async () => {
		const f = await setup(cutover);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			f.time("2026-10-20T15:59:00Z");
			await f.service.onModuleInit();
			await vi.advanceTimersByTimeAsync(0);
			await f.run("pending");
			f.complete();
			f.time("2026-10-20T16:00:00Z");
			await vi.advanceTimersByTimeAsync(60_000);
			expect(await f.store.session("s")).toMatchObject({ sync_pending: 1, synced_until: null });
			expect(f.gateway.listEvents).toHaveBeenCalled();
			f.events.get("s")!.push(charge("late", "2026-10-20T15:59:59.999Z", 120, 80));
			f.time("2026-10-20T16:05:00Z");
			await vi.advanceTimersByTimeAsync(300_000);
			expect(await f.store.session("s")).toMatchObject({ sync_pending: 0, gap_from: null });
			expect((await f.store.memberDayTotals("member_a", "2026-10-20")).tokens).toBe(200);
			expect((await f.store.memberDayTotals("member_a", "2026-10-21")).tokens).toBe(0);
			expect(f.send).toHaveBeenCalledTimes(1);
			expect(f.db.prepare("SELECT count(*) AS n FROM kit_usage_charges").get()).toEqual({ n: 1 });
		} finally {
			await f.service.onModuleDestroy();
			vi.useRealTimers();
		}
	});

	it("隔日首次查询：昨天的 13.95M 不拦截今日首轮，重复查询不再拉取事件", async () => {
		const f = await setup(cutover);
		f.time("2026-10-20T10:00:00Z");
		await f.service.setPolicy({ ...unlimited, daily_tokens: 10000000 }, "admin");
		await f.run("yesterday");
		f.events.get("s")!.push(charge("large", "2026-10-20T10:03:00Z", 13900000, 50000));
		f.complete("s", 13900000, 50000, 30);
		f.time("2026-10-21T03:00:00Z");
		const view = await f.service.member("member_a");
		expect(view.daily.slice(-2)).toEqual([
			{ day: "2026-10-20", tokens: 13950000, active_seconds: 30, tokens_status: "complete" },
			{ day: "2026-10-21", tokens: 0, active_seconds: 0, tokens_status: "complete" },
		]);
		expect(view.tokens.used).toBe(13950000);
		expect(view.day_state.tokens).toMatchObject({ used: 0, status: "ok" });
		const cursor = (await f.store.session("s"))?.synced_until;
		f.time("2026-10-21T03:05:00Z");
		vi.mocked(f.gateway.listEvents).mockClear();
		await Promise.all([f.service.member("member_a"), f.service.member("member_a", { dailyDays: 371 })]);
		expect(f.gateway.listEvents).not.toHaveBeenCalled();
		expect((await f.store.session("s"))?.synced_until).toBe(cursor);
		await expect(f.run("today")).resolves.toHaveProperty("event_ids");
	});

	it("同一轮跨北京时间月界，按每次模型结束时间拆分 Token、按发起日计时长，重启不重计", async () => {
		const f = await setup(cutover);
		const template = await listing(f.db);
		f.time("2026-10-31T15:58:00Z");
		await f.run("oct");
		const first = charge("one", "2026-10-31T15:59:59.999Z", 50, 30);
		const second = charge("two", "2026-10-31T16:00:00Z", 100, 20);
		f.events.get("s")!.push(first, second, first);
		f.complete("s", 150, 50, 180);
		f.time("2026-10-31T16:01:00Z");
		const stream = f.make();
		stream.enqueueUsage("s", first);
		stream.enqueueUsage("s", second);
		await stream.onModuleDestroy();
		expect(await f.store.agentDayTotals(entryId(f.db)!, "2026-11-01")).toMatchObject({ tokens: 120 });
		const view = await f.service.member("member_a");
		expect(view).toMatchObject({
			month: "2026-11",
			reset_at: "2026-11-30T16:00:00.000Z",
			tokens: { used: 120 },
			active_seconds: { used: 0 },
			day_state: { day: "2026-11-01", tokens: { used: 120 }, reset_at: "2026-11-01T16:00:00.000Z" },
		});
		expect(await f.store.totals("member_a", "2026-10")).toMatchObject({ tokens: 80, active_seconds: 180 });
		expect(await f.store.agentDayTotals(entryId(f.db)!, "2026-10-31")).toMatchObject({
			tokens: 80,
			active_seconds: 180,
		});
		expect(await f.service.template(template)).toMatchObject({
			tokens: { used: 120 },
			day_state: { tokens: { used: 120 } },
		});
		const reopened = await openDatabase(f.dataDir);
		cleanup.push(() => reopened.close());
		expect((await f.make(reopened).member("member_a")).tokens.used).toBe(120);
		expect(f.db.prepare("SELECT count(*) AS n FROM kit_usage_charges").get()).toEqual({ n: 2 });
	});

	it("升级库保留旧月期初，零点前迟到事件不回算，切换点只生成一次", async () => {
		const f = await setup(null);
		f.time("2026-10-20T10:00:00Z");
		await f.run("legacy");
		f.complete();
		const old = await f.service.member("member_a");
		expect(old).toMatchObject({
			accounting_version: "legacy",
			cutover_at: "2026-10-20T16:00:00.000Z",
			tokens: { used: 200 },
		});
		await f.run("across");
		f.events.get("s")!.push(charge("old", "2026-10-20T15:59:59Z", 100), charge("new", "2026-10-20T16:00:00Z", 50));
		f.complete("s", 270, 80, 6);
		f.time("2026-10-20T16:01:00Z");
		const view = await f.make().member("member_a");
		expect(view).toMatchObject({
			accounting_version: "event_v1",
			cutover_at: old.cutover_at,
			tokens: { used: 250 },
			day_state: { tokens: { used: 50 } },
		});
		expect(view.daily.slice(-2)).toMatchObject([
			{ tokens: 200, tokens_status: "legacy" },
			{ tokens: 50, tokens_status: "complete" },
		]);
		expect(f.db.prepare("SELECT opening_tokens,tokens FROM kit_usage_limit_months").get()).toEqual({
			opening_tokens: 200,
			tokens: 250,
		});
		expect((await f.service.member("member_a")).tokens.used).toBe(250);
	});

	it.each(["用量查询", "删除前补采"])("切换后累计值先从 100 变成 300，%s收到迟到的 200 只记一次", async (path) => {
		const f = await setup(null);
		const template = await listing(f.db);
		f.time("2026-10-31T15:50:00Z");
		await f.run("legacy");
		f.complete("s", 100, 0, 1);
		expect((await f.service.member("member_a")).tokens.used).toBe(100);
		f.time("2026-10-31T15:59:00Z");
		await f.run("across");
		f.time("2026-10-31T16:01:00Z");
		f.complete("s", 300, 0, 2);
		const final = f.details.get("s")!;
		await f.service.setPolicy({ ...unlimited, daily_tokens: 200 }, "admin");
		const missing = await f.service.member("member_a");
		expect(missing.day_state.tokens).toMatchObject({ used: null, status: "unavailable" });
		expect(missing.daily.at(-1)).toMatchObject({ tokens: 0, tokens_status: "incomplete" });
		await expect(f.run("blocked")).rejects.toMatchObject({ code: "conflict", details: { usage_unavailable: true } });
		await expect(f.service.captureUsageBeforeDelete("s", final)).rejects.toMatchObject({ code: "conflict" });
		expect(await f.store.session("s")).toMatchObject({ expected_input: 100, sync_pending: 1, synced_until: null });

		const reopened = await openDatabase(f.dataDir);
		cleanup.push(() => reopened.close());
		const service = f.make(reopened);
		f.events.get("s")!.push(charge("late", "2026-10-31T16:00:20Z", 200));
		f.time("2026-10-31T16:10:00Z");
		if (path === "删除前补采") await service.captureUsageBeforeDelete("s", final);
		const period = { tokens: { used: 200, status: "ok" } };
		expect(await service.member("member_a")).toMatchObject({
			...period,
			day_state: { tokens: { used: 200, status: "exceeded" } },
		});
		await service.captureUsageBeforeDelete("s", final);
		await expect(f.run("blocked")).rejects.toMatchObject({ code: "quota_exceeded", details: { used: 200 } });
		expect(f.send).toHaveBeenCalledTimes(2);
		expect(await service.template(template)).toMatchObject({ ...period, day_state: period });
		expect(await f.store.session("s")).toMatchObject({ expected_input: 300, sync_pending: 0, gap_from: null });
		expect((await f.store.totals("member_a", "2026-10")).tokens).toBe(100);
		expect(f.db.prepare("SELECT count(*) AS n FROM kit_usage_charges").get()).toEqual({ n: 1 });
	});

	it("跨切换点的旧调用只参与核对，实时与历史交错且部分明细迟到仍按输入输出分别核平", async () => {
		const f = await setup(null);
		f.time("2026-10-20T15:50:00Z");
		await f.run("legacy");
		f.complete("s", 80, 20, 1);
		await f.service.member("member_a");
		f.time("2026-10-20T15:59:00Z");
		await f.run("across");
		const old = charge("old", "2026-10-20T15:59:59Z", 30);
		const first = charge("first", "2026-10-20T16:00:00Z", 12, 8);
		const late = charge("late", "2026-10-20T16:00:30Z", 25, 25);
		f.time("2026-10-20T16:01:00Z");
		f.complete("s", 147, 53, 2);
		const stream = f.make();
		stream.enqueueUsage("s", first);
		await stream.onModuleDestroy();
		f.events.get("s")!.push(old, first);
		for (let i = 0; i < 2; i++) {
			const pending = await f.service.member("member_a");
			expect(pending.daily.at(-1)).toMatchObject({ tokens: 20, tokens_status: "incomplete" });
		}
		f.events.get("s")!.push(late);
		const view = await f.make().member("member_a");
		expect(view.tokens.used).toBe(170);
		expect(view.day_state.tokens.used).toBe(70);
		await f.service.captureUsageBeforeDelete("s", f.details.get("s")!);
		expect(await f.store.session("s")).toMatchObject({ expected_input: 147, expected_output: 53, gap_from: null });
		expect(f.db.prepare("SELECT count(*) AS n FROM kit_usage_charges").get()).toEqual({ n: 2 });
	});

	it("旧读数缺少时长时仍更新 Token 采集时间，不能用已记账的同额旧调用解释新差额", async () => {
		const f = await setup(null);
		f.time("2026-10-31T15:45:00Z");
		await f.run("old");
		f.events.get("s")!.push(charge("old", "2026-10-31T15:49:00Z", 100));
		f.time("2026-10-31T15:50:00Z");
		f.complete("s", 100, 0);
		f.details.set("s", { ...f.details.get("s")!, stats: undefined });
		expect((await f.service.member("member_a")).tokens.used).toBe(100);
		f.time("2026-10-31T15:59:00Z");
		await f.run("across");
		f.time("2026-10-31T16:01:00Z");
		f.complete("s", 200, 0);
		expect((await f.service.member("member_a")).tokens.status).toBe("unavailable");
		f.time("2026-11-01T16:01:00Z");
		expect((await f.service.member("member_a")).day_state.tokens.used).toBe(0);
		f.events.get("s")!.push(charge("late", "2026-10-31T16:00:05Z", 100));
		await f.service.captureUsageBeforeDelete("s", f.details.get("s")!);
		expect((await f.store.memberDayTotals("member_a", "2026-11-01")).tokens).toBe(100);
		expect((await f.store.session("s"))?.expected_input).toBe(200);
	});

	it("没有旧累计基线时，输入输出总和相同仍须分别核平，不能用首次快照补零", async () => {
		const f = await setup(null);
		f.time("2026-10-31T15:59:00Z");
		f.details.set("s", { ...f.details.get("s")!, usage: {} });
		await f.run("across");
		f.time("2026-10-31T16:01:00Z");
		f.complete("s", 120, 80);
		expect((await f.service.member("member_a")).tokens.status).toBe("unavailable");
		f.events.get("s")!.push(charge("late", "2026-10-31T16:00:01Z", 120, 80));
		f.complete("s", 130, 70);
		await expect(f.service.captureUsageBeforeDelete("s", f.details.get("s")!)).rejects.toMatchObject({
			code: "conflict",
		});
		f.complete("s", 120, 80);
		await f.service.captureUsageBeforeDelete("s", f.details.get("s")!);
		expect((await f.service.member("member_a")).tokens.used).toBe(200);
		expect(await f.store.session("s")).toMatchObject({ expected_input: 120, expected_output: 80, gap_from: null });
	});

	it("累计值已增但历史事件暂缺时不能显示为零，恢复后迟到事件只补回原日", async () => {
		const f = await setup(cutover);
		const template = await listing(f.db);
		f.time("2026-10-21T01:00:00Z");
		await f.service.setPolicy({ ...unlimited, daily_tokens: 200 }, "admin");
		await f.run("missing");
		f.complete();
		const view = await f.service.member("member_a");
		expect(view.day_state.tokens).toMatchObject({ status: "unavailable", used: null });
		expect(view.daily.at(-1)?.tokens_status).toBe("incomplete");
		expect((await f.service.template(template)).day_state.tokens.status).toBe("unavailable");
		await expect(f.run("unknown")).rejects.toMatchObject({ code: "conflict", details: { usage_unavailable: true } });
		f.time("2026-10-22T03:00:00Z");
		expect((await f.service.member("member_a")).day_state.tokens.used).toBe(0);
		f.events.get("s")!.push(charge("late", "2026-10-21T01:00:00Z", 120, 80));
		const fixed = await f.service.member("member_a");
		expect(fixed.daily.slice(-2)).toMatchObject([{ tokens: 200, tokens_status: "complete" }, { tokens: 0 }]);
		expect(fixed.tokens.used).toBe(200);
	});

	it("共享模版预览仅将当天结束的调用计入日限额，其他成员补采不重复写账", async () => {
		const f = await setup(cutover);
		const template = await listing(f.db);
		f.time("2026-10-28T12:00:00Z");
		await f.service.setTemplate(template, { ...unlimited, daily_tokens: 100 }, "admin");
		await f.run("member-a");
		f.events.get("s")!.push(charge("yesterday", "2026-10-28T12:01:00Z", 150));
		f.complete("s", 150, 0, 2);
		f.time("2026-10-28T16:01:00Z");
		await f.member("member_b");
		await f.session("sb", "member_b");
		await expect(f.run("member-b", "sb")).resolves.toHaveProperty("event_ids");
		f.events.get("sb")!.push(charge("today", "2026-10-28T16:01:00Z", 100));
		f.complete("sb", 100, 0, 2);
		await expect(f.run("blocked")).rejects.toMatchObject({
			code: "quota_exceeded",
			details: { scope: "template", period: "day", used: 100 },
		});
		await f.service.member("member_b");
		expect((await f.service.template(template)).tokens.used).toBe(250);
	});

	it("跨月审批校验当前月的 Token 和原受理周期的执行时长", async () => {
		const f = await setup(cutover);
		f.time("2026-10-31T15:45:00Z");
		await f.service.setPolicy({ ...unlimited, monthly_tokens: 200, monthly_active_seconds: 2 }, "admin");
		await f.run("october");
		f.events.get("s")!.push(charge("first", "2026-10-31T15:49:00Z", 120, 80));
		f.complete();
		f.details.set("s", { ...f.details.get("s")!, stop_reason: { type: "requires_action" } });
		f.time("2026-10-31T16:01:00Z");
		const submit = vi.fn(async () => ({ event_ids: ["approval"] }));
		const approval = () => f.service.runApproval("s", { batch_id: "b", call_id: "c", result: "allow" }, submit);
		await expect(approval()).rejects.toMatchObject({
			code: "quota_exceeded",
			details: { month: "2026-10", metric: "active_seconds" },
		});
		await f.service.setPolicy({ ...unlimited, monthly_tokens: 200 }, "admin");
		await expect(approval()).resolves.toHaveProperty("event_ids");
		f.events.get("s")!.push(charge("second", "2026-10-31T16:01:01Z", 30, 20));
		f.time("2026-10-31T16:02:00Z");
		f.complete("s", 150, 100, 5);
		expect(await f.service.member("member_a")).toMatchObject({ tokens: { used: 50 }, active_seconds: { used: 0 } });
		expect(await f.store.totals("member_a", "2026-10")).toMatchObject({ tokens: 200, active_seconds: 5 });
	});

	it("采集超时不推进游标，重启从未完成的窗口恢复", async () => {
		const f = await setup(cutover);
		f.time("2026-10-28T06:00:00Z");
		await f.run("unfinished");
		f.complete();
		f.events.get("s")!.push(charge("pending", "2026-10-28T06:00:00Z", 120, 80));
		vi.mocked(f.gateway.listEvents).mockRejectedValueOnce(new Error("timeout"));
		expect((await f.service.member("member_a")).tokens.status).toBe("unavailable");
		expect(await f.store.session("s")).toMatchObject({ synced_until: null, sync_pending: 1 });
		const restarted = f.make();
		await restarted.onModuleInit();
		await vi.waitFor(async () => expect((await f.store.session("s"))?.sync_pending).toBe(0));
		await restarted.onModuleDestroy();
		expect(await f.store.memberDayTotals("member_a", "2026-10-28")).toMatchObject({ tokens: 200, active_seconds: 2 });
	});

	it("迟到事件早于重叠窗口，发现累计变化后扩大查询并只补原日", async () => {
		const f = await setup(cutover);
		f.time("2026-10-25T10:00:00Z");
		await f.run("late");
		f.time("2026-10-25T12:00:00Z");
		f.complete("s", 0, 0, 1);
		await f.service.member("member_a");
		vi.mocked(f.gateway.listEvents).mockImplementation(async (id, opts) => ({
			events: f.events
				.get(id)!
				.filter((e) => e.created_at && (!opts?.createdAtGte || e.created_at >= opts.createdAtGte)),
			next_page_token: null,
		}));
		f.events.get("s")!.push(charge("late", "2026-10-25T10:10:00Z", 200));
		f.complete("s", 200, 0, 1);
		f.time("2026-10-26T10:00:00Z");
		const view = await f.service.member("member_a");
		expect(view.daily.slice(-2)).toMatchObject([{ tokens: 200 }, { tokens: 0 }]);
		expect(view.tokens.used).toBe(200);
	});

	it("首次受理前缺少累计值，实时已入账的事件仍能通过完整历史核对", async () => {
		const f = await setup(cutover);
		f.time("2026-10-25T09:00:00Z");
		f.details.set("s", { ...f.details.get("s")!, usage: {} });
		await f.run("no-baseline");
		const event = charge("realtime", "2026-10-25T09:01:00Z", 120, 80);
		f.time("2026-10-25T09:02:00Z");
		f.complete();
		const stream = f.make();
		stream.enqueueUsage("s", event);
		await stream.onModuleDestroy();
		expect((await f.store.session("s"))?.expected_input).toBeNull();
		// 详情和历史可能同时落后于实时流，不得提前把基线固定为 0。
		f.complete("s", 0, 0);
		expect((await f.service.member("member_a")).tokens.status).toBe("unavailable");
		f.complete();
		expect((await f.service.member("member_a")).tokens.status).toBe("unavailable");
		f.events.get("s")!.push(event);
		expect((await f.service.member("member_a")).tokens).toMatchObject({ status: "ok", used: 200 });
		expect(await f.store.session("s")).toMatchObject({
			expected_input: 120,
			expected_output: 80,
			sync_pending: 0,
			gap_from: null,
		});
		expect(f.db.prepare("SELECT count(*) AS n FROM kit_usage_charges").get()).toEqual({ n: 1 });
	});

	it("已结清会话远端消失且本地快照滞后，后续查询沿用已核对的用量", async () => {
		const f = await setup(cutover);
		const template = await listing(f.db);
		f.time("2026-10-25T09:00:00Z");
		await f.run("complete");
		f.events.get("s")!.push(charge("confirmed", "2026-10-25T09:00:00Z", 120, 80));
		f.complete();
		await f.service.member("member_a");
		await f.snapshots.syncMember("member_a");
		const revision = await f.snapshots.beginCapture("s");
		await f.snapshots.save("s", { input_tokens: 60, output_tokens: 40, active_seconds: 1 }, "idle", revision!);
		await f.snapshots.markDeleted("s", { remoteMissing: true });
		f.details.delete("s");
		f.get.mockClear();
		const day = { tokens: { used: 200 }, active_seconds: { used: 2 } };
		expect((await f.service.member("member_a")).day_state).toMatchObject(day);
		expect((await f.service.template(template)).day_state).toMatchObject(day);
		expect(f.get).not.toHaveBeenCalledWith("s");
	});

	it("已结束的上月会话查询失败，不使新月份的用量变为未知", async () => {
		const f = await setup(cutover);
		f.time("2026-10-28T06:00:00Z");
		await f.run("old");
		f.complete();
		f.events.get("s")!.push(charge("old", "2026-10-28T06:00:00Z", 120, 80));
		await f.service.member("member_a");
		f.time("2026-11-03T01:00:00Z");
		f.get.mockRejectedValueOnce(new Error("gone"));
		expect(await f.service.member("member_a")).toMatchObject({
			tokens: { used: 0 },
			day_state: { tokens: { used: 0 } },
		});
	});
});
