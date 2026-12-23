import type { SessionEvent } from "@openagentkit/sdk/protocol";
import { describe, expect, it, vi } from "vitest";
import { MemberDirectoryService } from "../src/service/shared/member-directory.ts";
import { MemberUsageService } from "../src/service/shared/member-usage.ts";
import { SessionDeletionService } from "../src/service/shared/session/session-deletion.ts";
import { SessionHistoryService } from "../src/service/shared/session/session-history.ts";
import { SessionUsageSnapshotService } from "../src/service/shared/usage/session-usage-snapshot.ts";
import { UsageCollectionService } from "../src/service/shared/usage/usage-collection.ts";
import { openDatabase } from "../src/store/db.ts";
import { createMemorySessionMessageStore } from "../src/store/session-messages.ts";
import { createSqliteDatabase } from "../src/store/sqlite.ts";
import { createEventBufferRegistry } from "../src/utils/event-buffer.ts";
import { createSessionIndexFixture } from "./helpers/agent-access.ts";
import { cleanup, detail, entryId, listing, setup, unlimited } from "./helpers/usage-scenario.ts";

// 以北京时间 11 月 1 日零点为原点。所有偏移量的单位都是秒。
const midnight = Date.parse("2026-11-01T00:00:00+08:00");
const instant = (seconds: number) => midnight + seconds * 1000;
const iso = (seconds: number) => new Date(instant(seconds)).toISOString();
const member = "member_a";
const yesterday = "2026-10-31";
const today = "2026-11-01";

interface Stop {
	id: string;
	start?: number; // 省略即缺少 turn_usage
	end: number;
	approval?: boolean;
	pending?: string[];
}

function status({ id, start, end, approval, pending }: Stop): SessionEvent {
	const data = {
		session_status: "idle",
		stop_reason: {
			type: approval ? "requires_action" : "end_turn",
			...(pending && { pending_batch_id: "b", pending_call_ids: pending }),
		},
		...(start !== undefined && {
			turn_usage: {
				runtime_start_ms: instant(start),
				runtime_end_ms: instant(end),
				runtime_ms: instant(end) - instant(start),
			},
		}),
	};
	return { type: "session_status", event_id: id, created_at: iso(end), content: [{ type: "data", data }] };
}

async function scenario() {
	const f = await setup(null);
	const template = await listing(f.db);
	const entry = entryId(f.db)!;
	const at = (seconds: number) => f.time(iso(seconds));
	at(-200_000);
	// 用真实的首次查询确定切换点，避免手工设置服务内部进度。
	await f.service.member(member);
	const history = vi.mocked(f.gateway.listEvents).mockImplementation(async (session, opts) => ({
		events: f.events.get(session)!.filter((event) => {
			if (opts?.types && !opts.types.includes(event.type)) return false;
			if (opts?.createdAtGte && (!event.created_at || event.created_at < opts.createdAtGte)) return false;
			if (opts?.createdAtLt && (!event.created_at || event.created_at >= opts.createdAtLt)) return false;
			return true;
		}),
		next_page_token: null,
	}));
	function finish(stop: Stop, cumulative?: number, session = "s") {
		const event = status(stop);
		f.events.get(session)!.push(event);
		f.details.set(session, {
			...detail(session),
			stats: cumulative === undefined ? undefined : { active_seconds: cumulative },
			stop_reason: { type: stop.approval ? "requires_action" : "end_turn" },
		});
		at(stop.end + 1);
		return event;
	}
	function amend(stop: Stop) {
		// 更新已有状态快照的明细，累计时长保持不变。
		const events = f.events.get("s")!;
		const index = events.findIndex((event) => event.event_id === stop.id);
		expect(index).toBeGreaterThanOrEqual(0);
		events[index] = status(stop);
	}
	return { ...f, at, template, entry, history, finish, amend };
}

type Scenario = Awaited<ReturnType<typeof scenario>>;

function approve(f: Pick<Scenario, "service">, callId: string) {
	return f.service.runApproval("s", { batch_id: "b", call_id: callId, result: "allow" }, async () => ({
		event_ids: [`approved-${callId}`],
	}));
}

async function expectLedgers(f: Scenario, october: number, november: number) {
	for (const [day, seconds] of [
		[yesterday, october],
		[today, november],
	] as const) {
		const month = day.slice(0, 7);
		expect((await f.store.memberDayTotals(member, day)).active_seconds).toBe(seconds);
		expect((await f.store.totals(member, month)).active_seconds).toBe(seconds);
		expect((await f.store.agentDayTotals(f.entry, day)).active_seconds).toBe(seconds);
		expect((await f.store.agentTotals(f.entry, month)).active_seconds).toBe(seconds);
	}
}

describe("按运行段计量执行时长", () => {
	it("跨北京零点的运行段按毫秒拆分，审批等待不计时，实时和历史只入账一次", async () => {
		const f = await scenario();
		f.at(-21);
		await f.service.setPolicy({ ...unlimited, monthly_active_seconds: 20 }, "admin");
		await f.run("before");
		const first = f.finish({ id: "paused", start: -20.25, end: 9.75, approval: true }, 30);
		const stream = f.make();
		stream.enqueueUsage("s", first);
		await stream.onModuleDestroy();
		// 不经过用量查询，直接确认实时入账。
		await expectLedgers(f, 20.25, 9.75);

		// 上月已达限，本月只用 9.75 秒，按本月额度允许审批续执行。
		f.at(609.75);
		await approve(f, "c");
		f.finish({ id: "done", start: 609.75, end: 629.75 }, 50);
		const view = await f.service.member(member);
		expect(view.active_seconds).toMatchObject({ used: 29.75, status: "exceeded" });
		expect(view.day_state.active_seconds.used).toBe(29.75);
		await f.make().member(member);
		await expectLedgers(f, 20.25, 29.75);
	});

	it("完整的 700 毫秒事件优先于取整的 1 秒累计，取整差异也不能转给下一轮", async () => {
		const f = await scenario();
		f.at(0);
		await f.run("rounded");
		f.finish({ id: "rounded", start: 0, end: 0.7 }, 1);
		expect((await f.service.member(member)).active_seconds).toMatchObject({ used: 0.7, provisional_seconds: 0 });
		await expectLedgers(f, 0, 0.7);

		await f.run("missing");
		f.finish({ id: "missing", end: 3 }, 2);
		expect((await f.make().member(member)).active_seconds).toMatchObject({ used: 1.7, provisional_seconds: 1 });
		await expectLedgers(f, 0, 1.7);
	});

	it.each([20, 1, 0.5])("同一请求先到 30 秒明细，迟到的 %s 秒仍占用日限额，补齐后只计一次", async (late) => {
		const f = await scenario();
		const total = 30 + late;
		f.at(0);
		await f.service.setPolicy({ ...unlimited, daily_active_seconds: total }, "admin");
		await f.run("first");
		f.at(60);
		f.details.set("s", detail("s", 0, 0, total));
		expect((await f.service.member(member)).active_seconds).toMatchObject({
			used: total,
			provisional_seconds: total,
		});

		// 历史页已读完，但第二条状态事件整条尚未出现，不能把剩余暂记当成取整误差。
		f.events.get("s")!.push(status({ id: "first", start: 0, end: 30 }));
		f.at(600);
		const partial = { used: total, provisional_seconds: late };
		expect((await f.service.member(member)).day_state.active_seconds).toMatchObject({ ...partial, status: "exceeded" });
		expect((await f.service.template(f.template)).active_seconds).toMatchObject(partial);
		expect(await f.store.session("s")).toMatchObject({ duration_pending: 1, duration_expected: total });
		const blocked = { code: "quota_exceeded", details: { metric: "active_seconds", period: "day", used: total } };
		await expect(f.run("blocked")).rejects.toMatchObject(blocked);

		// 第二段已经在 5 分钟重叠窗口外。重启后应从原请求补采，正式明细抵扣余量。
		const reopened = await openDatabase(f.dataDir);
		cleanup.push(() => reopened.close());
		f.events.get("s")!.push(status({ id: "second", start: 35, end: 35 + late }));
		f.at(1200);
		const final = await f.make(reopened).member(member);
		expect(final.active_seconds).toMatchObject({ used: total, provisional_seconds: 0, incomplete: false });
		expect(await f.store.session("s")).toMatchObject({ duration_pending: 0, duration_expected: total });
		await expect(f.run("still-blocked")).rejects.toMatchObject(blocked);
		expect(f.send).toHaveBeenCalledOnce();
		await expectLedgers(f, 0, total);
	});

	it("累计先到暂记 1 秒，迟到的完整明细只有 700 毫秒，取整尾差也应撤销", async () => {
		const f = await scenario();
		f.at(0);
		await f.run("rounded");
		f.finish({ id: "rounded", end: 0.7 }, 1);
		expect((await f.service.member(member)).active_seconds).toMatchObject({ used: 1, provisional_seconds: 1 });

		f.amend({ id: "rounded", start: 0, end: 0.7 });
		const corrected = { used: 0.7, provisional_seconds: 0, incomplete: false };
		expect((await f.service.member(member)).active_seconds).toMatchObject(corrected);
		expect((await f.make().member(member)).day_state.active_seconds).toMatchObject(corrected);
		await expectLedgers(f, 0, 0.7);
	});

	it("实时和历史重放同一段时，按同次请求的运行段合计撤销取整尾差", async () => {
		const f = await scenario();
		f.at(0);
		await f.run("rounded");
		f.at(5);
		f.details.set("s", detail("s", 0, 0, 2));
		expect((await f.service.member(member)).active_seconds.provisional_seconds).toBe(2);

		const first = status({ id: "first", start: 0, end: 0.6 });
		const stream = f.make();
		stream.enqueueUsage("s", first);
		await stream.onModuleDestroy();
		f.events.get("s")!.push(first);
		expect((await f.service.member(member)).active_seconds).toMatchObject({ used: 2, provisional_seconds: 1.4 });
		f.events.get("s")!.push(status({ id: "second", start: 1, end: 2.1 }));
		expect((await f.service.member(member)).active_seconds).toMatchObject({ used: 1.7, provisional_seconds: 0 });
		await expectLedgers(f, 0, 1.7);
	});

	it("审批前的事件已记 700 毫秒，审批后累计从 1 秒升至 2 秒，只暂记新增的 1 秒", async () => {
		const f = await scenario();
		f.at(0);
		await f.run("rounded");
		f.finish({ id: "paused", start: 0, end: 0.7, approval: true }, 1);
		await approve(f, "resume");
		f.finish({ id: "missing", end: 3 }, 2);
		expect((await f.service.member(member)).active_seconds).toMatchObject({ used: 1.7, provisional_seconds: 1 });
		await expectLedgers(f, 0, 1.7);
	});

	it("同批审批仍有待处理项时没有恢复执行，不应产生缺口或阻碍最终恢复后的补差", async () => {
		const f = await scenario();
		f.at(0);
		await f.run("batch");
		const paused = { id: "paused", start: 0, end: 15, approval: true };
		f.finish({ ...paused, pending: ["first", "second"] }, 15);
		await approve(f, "first");
		// 同一状态快照只更新待审批列表，既没有再次运行，也没有增加累计。
		f.amend({ ...paused, pending: ["second"] });
		f.at(20);
		await approve(f, "second");

		f.finish({ id: "done", end: 45 }, 40);
		expect((await f.make().member(member)).active_seconds).toMatchObject({
			used: 40,
			provisional_seconds: 25,
			incomplete: false,
		});
		await expectLedgers(f, 0, 40);
	});

	it("上轮已入账 30 秒，累计值在下一轮才从 100 追到 130，不能再给下一轮补 30 秒", async () => {
		const f = await scenario();
		f.at(0);
		f.details.set("s", detail("s", 0, 0, 100));
		await f.run("first");
		f.finish({ id: "first", start: 0, end: 30 }, 100);
		expect((await f.service.member(member)).active_seconds.used).toBe(30);

		f.at(35);
		await f.run("second");
		f.finish({ id: "second", end: 45 }, 130);
		expect((await f.make().member(member)).active_seconds.used).toBe(30);
		f.amend({ id: "second", start: 35, end: 45 });
		f.details.set("s", detail("s", 0, 0, 140));
		expect((await f.service.member(member)).active_seconds.used).toBe(40);
		await expectLedgers(f, 0, 40);
	});

	it("同一请求先记入 30 秒正式段，只补余额 20 秒，迟到后跨月改账且不改变 Token 进度", async () => {
		const f = await scenario();
		f.at(-45);
		f.details.set("s", detail("s", 0, 0, 100));
		await f.run("over-month");
		f.finish({ id: "first", start: -40, end: -10 }, 130);
		f.finish({ id: "second", end: 21 }, 150);
		await f.service.member(member);
		await expectLedgers(f, 50, 0);
		const previous = await f.store.session("s");
		f.history.mockClear();
		f.amend({ id: "second", start: 1, end: 21 });
		f.at(3700);
		const now = await f.make().member(member);
		expect(now.active_seconds).toMatchObject({ used: 20, provisional_seconds: 0, incomplete: false });
		expect(now.tokens.used).toBe(0);
		expect(f.history.mock.calls.every(([, opts]) => opts?.types?.includes("session_status"))).toBe(true);
		expect(await f.store.session("s")).toMatchObject({
			sync_pending: 0,
			synced_until: previous?.synced_until,
			expected_input: 0,
			expected_output: 0,
		});
		await expectLedgers(f, 30, 20);
		await f.service.member(member);
		await expectLedgers(f, 30, 20);
	});

	it("运行中不暂记累计增量，读数倒退和首次缺少基线也不能补差", async () => {
		const f = await scenario();
		f.at(0);
		f.details.set("s", detail("s", 0, 0, 100));
		await f.run("active");
		f.at(25);
		f.details.set("s", { ...detail("s", 0, 0, 120), status: "running", stop_reason: undefined });
		expect((await f.service.member(member)).active_seconds).toMatchObject({
			used: 0,
			provisional_seconds: 0,
			incomplete: false,
		});
		f.finish({ id: "bad", end: 60 }, 110);
		expect((await f.service.member(member)).active_seconds).toMatchObject({
			used: 0,
			provisional_seconds: 0,
			incomplete: true,
		});
		await f.session("unbased");
		f.details.set("unbased", { ...detail("unbased"), stats: undefined });
		await f.run("unknown", "unbased");
		f.finish({ id: "no-baseline", end: 70 }, 333, "unbased");
		await f.make().member(member);
		await expectLedgers(f, 0, 0);
	});

	it("补采失败时允许可靠差值，迟到的零时长正式事件会撤销暂记", async () => {
		const f = await scenario();
		f.at(0);
		await f.run("retry");
		f.finish({ id: "zero", end: 10 }, 1);
		const normal = f.history.getMockImplementation()!;
		f.history.mockImplementation(async (id, opts) => {
			if (opts?.types?.includes("session_status")) throw new Error("unavailable");
			return normal(id, opts);
		});
		expect((await f.service.member(member)).active_seconds).toMatchObject({ used: 1, provisional_seconds: 1 });
		expect(await f.store.session("s")).toMatchObject({
			duration_synced_until: null,
			sync_pending: 0,
			duration_pending: 1,
		});
		f.amend({ id: "zero", start: 10, end: 10 });
		f.history.mockImplementation(normal);
		expect((await f.service.member(member)).active_seconds).toMatchObject({
			used: 0,
			provisional_seconds: 0,
			incomplete: false,
		});
		await expectLedgers(f, 0, 0);
	});

	it("跨月迟到明细替换原月暂记，成员和共享模板同步修正，重复回放不重计", async () => {
		const f = await scenario();
		f.at(-40);
		f.details.set("s", detail("s", 0, 0, 100));
		await f.run("split");
		f.finish({ id: "paused", start: -40, end: -10, approval: true }, 130);
		f.at(-5);
		await approve(f, "c");
		f.finish({ id: "early", end: 5, approval: true }, 135);
		f.at(10);
		await approve(f, "again");
		f.finish({ id: "late", end: 25 }, 150);
		await f.service.member(member);
		await expectLedgers(f, 50, 0);

		// 两段各自迟到，第一段只替换对应的 5 秒，余下 15 秒仍占用受理日额度。
		f.amend({ id: "early", start: 0, end: 5, approval: true });
		f.at(3600);
		await f.service.member(member);
		await expectLedgers(f, 45, 5);
		f.amend({ id: "late", start: 10, end: 25 });
		f.at(7200);
		const view = await f.make().member(member);
		expect(view.day_state.active_seconds.used).toBe(20);
		expect((await f.service.template(f.template)).active_seconds.used).toBe(20);
		const replay = f.make();
		replay.enqueueUsage("s", status({ id: "duplicate", start: 10, end: 25 }));
		await replay.onModuleDestroy();
		await expectLedgers(f, 30, 20);
	});

	it("getSession 失败时仍独立读取时长明细，累计恢复后不重复补差", async () => {
		const f = await scenario();
		f.at(0);
		await f.run("unavailable");
		f.finish({ id: "first", start: 1, end: 31 }, 30);
		f.get.mockRejectedValueOnce(new Error("offline"));
		await f.service.member(member);
		await expectLedgers(f, 0, 30);
		expect((await f.service.member(member)).active_seconds.used).toBe(30);
	});

	it("两轮之间缺少有效累计读数，无法归属的 93 秒不得全部补给后一轮", async () => {
		const f = await scenario();
		f.at(-80);
		f.details.set("s", detail("s", 0, 0, 100));
		await f.run("october");
		f.finish({ id: "missing-first", end: -20 });
		f.at(5);
		await f.run("november");
		f.finish({ id: "missing-second", end: 45 }, 193);
		const view = await f.service.member(member);
		expect(view.active_seconds).toMatchObject({ used: 0, incomplete: true });
		await expectLedgers(f, 0, 0);
		f.amend({ id: "missing-first", start: -80, end: -20 });
		f.amend({ id: "missing-second", start: 12, end: 45 });
		await f.make().member(member);
		await expectLedgers(f, 60, 33);
	});

	it("时长独立切换，切换前受理的请求跨零点审批仍用旧账，同一会话后续新请求才使用事件", async () => {
		const f = await setup("2026-10-01T16:00:00.000Z"); // Token 已启用事件口径
		f.time(iso(-35));
		await f.run("legacy");
		f.events.get("s")!.push(status({ id: "paused", start: -30, end: -10, approval: true }));
		f.details.set("s", { ...detail("s", 0, 0, 20), stop_reason: { type: "requires_action" } });
		f.time(iso(30));
		await approve(f, "c");
		f.events.get("s")!.push(status({ id: "resumed", start: 30, end: 60 }));
		f.details.set("s", detail("s", 0, 0, 50));
		f.time(iso(65));
		expect((await f.make().member(member)).active_seconds.used).toBe(0);
		expect((await f.store.memberDayTotals(member, yesterday)).active_seconds).toBe(50);

		await f.run("first-new");
		f.events.get("s")!.push(status({ id: "new", start: 70, end: 80 }));
		// 新请求只拿到事件，旧轮次迟到的实时回放不得变更原账。
		f.details.set("s", { ...detail("s"), stats: undefined });
		f.time(iso(90));
		const stream = f.make();
		stream.enqueueUsage("s", status({ id: "replayed", start: 30, end: 60 }));
		await stream.onModuleDestroy();
		expect((await f.make().member(member)).active_seconds.used).toBe(10);
		expect((await f.store.memberDayTotals(member, yesterday)).active_seconds).toBe(50);
	});

	it("Token 已核平而时长仍缺失，启动和零点都能补查前天的会话，无需打开用量页", async () => {
		const f = await scenario();
		f.at(-90_000);
		await f.run("missing");
		f.finish({ id: "delayed", end: -89_970 });
		const initial = await f.service.member(member);
		expect(initial.tokens).toMatchObject({ status: "ok", used: 0 });
		expect(initial.active_seconds).toMatchObject({ incomplete: true });
		expect(await f.store.session("s")).toMatchObject({ sync_pending: 0, gap_from: null });
		f.history.mockClear();
		const service = f.make();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			f.at(-1);
			f.get.mockRejectedValueOnce(new Error("duration retry only"));
			await service.onModuleInit();
			await vi.advanceTimersByTimeAsync(0);
			expect(await f.store.session("s")).toMatchObject({ sync_pending: 0, gap_from: null, duration_pending: 1 });
			expect(f.history.mock.calls.some(([, opts]) => opts?.types?.includes("session_status"))).toBe(true);
			f.history.mockClear();
			f.amend({ id: "delayed", start: -90_000, end: -89_970 });
			f.at(0);
			await vi.advanceTimersByTimeAsync(1_000);
			expect(f.history.mock.calls.some(([, opts]) => opts?.types?.includes("session_status"))).toBe(true);
			expect((await f.store.memberDayTotals(member, "2026-10-30")).active_seconds).toBe(30);
			expect((await f.store.agentTotals(f.entry, "2026-10")).active_seconds).toBe(30);
			expect((await f.store.totals(member, "2026-11")).active_seconds).toBe(0);
			expect(f.send).toHaveBeenCalledOnce();
		} finally {
			await service.onModuleDestroy();
			vi.useRealTimers();
		}
	});
});

describe("时长限额与补采恢复", () => {
	it("分别入账的 700 和 100 毫秒达到 0.8 秒限额，不能因浮点误差放行", async () => {
		const f = await scenario();
		f.at(0);
		await f.service.setPolicy({ ...unlimited, daily_active_seconds: 0.8 }, "admin");
		await f.run("first");
		f.finish({ id: "first", start: 0, end: 0.7 }, 0.7);
		await f.run("second");
		f.finish({ id: "second", start: 2, end: 2.1 }, 0.8);
		// 共享模板此时只有 700 毫秒已入账，另外 100 毫秒来自其他成员的只读预览。
		await f.member("member_b");
		await f.session("other", "member_b");
		await f.service.setTemplate(f.template, { ...unlimited, daily_active_seconds: 0.8 }, "admin");
		await expect(f.run("other", "other")).rejects.toMatchObject({
			code: "quota_exceeded",
			details: { scope: "template", metric: "active_seconds", period: "day", used: 0.8 },
		});
		await expect(f.run("third")).rejects.toMatchObject({
			code: "quota_exceeded",
			details: { metric: "active_seconds", period: "day", used: 0.8 },
		});
		await expectLedgers(f, 0, 0.8);
	});

	it.each([
		{ period: "day", limits: { daily_active_seconds: 50 } },
		{ period: "month", limits: { monthly_active_seconds: 50 } },
	])("只补同一范围内未入账的差额，暂记时长触及 $period 限额时拒绝发送", async ({ limits, period }) => {
		const f = await scenario();
		f.at(0);
		await f.service.setPolicy({ ...unlimited, ...limits }, "admin");
		await f.run("first");
		f.finish({ id: "first", start: 0, end: 30 }, 30);
		f.at(35);
		await f.run("second");
		f.finish({ id: "second", end: 55 }, 50);

		const expected = { used: 50, provisional_seconds: 20 };
		const view = await f.service.member(member);
		expect(view.day_state.active_seconds).toMatchObject(expected);
		expect(view.active_seconds).toMatchObject(expected);
		expect((await f.service.template(f.template)).day_state.active_seconds).toMatchObject(expected);
		await expect(f.run("blocked")).rejects.toMatchObject({
			code: "quota_exceeded",
			details: { metric: "active_seconds", used: 50, period },
		});
		expect(f.send).toHaveBeenCalledTimes(2);
		f.amend({ id: "second", start: 35, end: 55 });
		const corrected = await f.service.member(member);
		expect(corrected.active_seconds.used).toBe(50);
		expect(corrected.active_seconds.provisional_seconds ?? 0).toBe(0);
	});

	it("两种时长来源均缺失时按已有小计放行，后续补齐达到限额即拦截，Token 仍有独立保护", async () => {
		const f = await scenario();
		f.at(0);
		await f.service.setPolicy({ ...unlimited, daily_active_seconds: 60, daily_tokens: 1 }, "admin");
		await f.run("known");
		f.finish({ id: "known", start: 0, end: 50 }, 50);
		await f.run("unknown");
		f.finish({ id: "unknown", end: 70 });
		const partial = { status: "ok", used: 50, incomplete: true };
		expect((await f.service.member(member)).day_state.active_seconds).toMatchObject(partial);
		expect((await f.service.template(f.template)).active_seconds).toMatchObject(partial);

		await f.session("new");
		await expect(f.run("allowed", "new")).resolves.toHaveProperty("event_ids");
		f.finish({ id: "empty", start: 72, end: 72 }, 0, "new");
		// 未采到 Token 明细时，即使时长未达限也不能放行。
		f.details.set("new", { ...detail("new"), usage: {} });
		await expect(f.run("unconfirmed", "new")).rejects.toMatchObject({
			code: "conflict",
			details: { metric: "tokens", usage_unavailable: true },
		});
		f.details.set("new", detail("new"));
		f.amend({ id: "unknown", start: 55, end: 70 });
		f.details.set("s", detail("s", 0, 0, 65));
		await expect(f.run("blocked", "new")).rejects.toMatchObject({
			code: "quota_exceeded",
			details: { metric: "active_seconds", period: "day", used: 65 },
		});
		expect(f.send).toHaveBeenCalledTimes(3);
	});

	it("成员重新检查本会话时计入另一成员尚未入账的时长，模板提额后可恢复发送", async () => {
		const f = await scenario();
		f.at(0);
		await f.member("member_b");
		await f.session("other", "member_b");
		const recheck = () => f.service.member("member_b", { sessionId: "other" });
		await f.service.setTemplate(f.template, { ...unlimited, daily_active_seconds: 50 }, "admin");
		expect((await recheck()).template_available).toBe(true);
		await f.run("first");
		f.finish({ id: "first", start: 0, end: 50 }, 50);
		// 本人未用时长，只有模板已达限。重查不能写入另一成员的账本或读取其会话视图。
		await expect(recheck()).resolves.toMatchObject({ template_available: false, active_seconds: { used: 0 } });
		expect((await f.store.memberDayTotals(member, today)).active_seconds).toBe(0);
		await expect(f.service.member("member_b", { sessionId: "s" })).rejects.toMatchObject({ code: "not_found" });
		await expect(f.run("draft", "other")).rejects.toMatchObject({
			code: "quota_exceeded",
			details: { scope: "template", used: 50 },
		});

		await f.service.member(member);
		await f.service.setTemplate(f.template, { ...unlimited, daily_active_seconds: 60 }, "admin");
		expect((await recheck()).template_available).toBe(true);
		await expect(f.run("draft", "other")).resolves.toHaveProperty("event_ids");
		expect(f.send).toHaveBeenCalledTimes(2);
	});

	it("另一成员详情读取失败时，共享模板仍按可读取的正式运行段只读校验限额", async () => {
		const f = await scenario();
		f.at(0);
		await f.member("member_b");
		await f.session("other", "member_b");
		await f.service.setTemplate(f.template, { ...unlimited, daily_active_seconds: 50 }, "admin");
		await f.run("first");
		f.finish({ id: "first", start: 0, end: 50 }, 50);
		f.get.mockImplementation(async (id) => {
			if (id === "s") throw new Error("offline");
			return f.details.get(id) ?? null;
		});
		await expect(f.service.member("member_b", { sessionId: "other" })).resolves.toMatchObject({
			template_available: false,
		});
		await expect(f.run("blocked", "other")).rejects.toMatchObject({
			code: "quota_exceeded",
			details: { scope: "template", metric: "active_seconds", period: "day", used: 50 },
		});
		expect(f.send).toHaveBeenCalledTimes(1);
		await expectLedgers(f, 0, 0);
	});

	it("共享模板预览期间发生跨日更正，会话总量未变也须按新日账校验，不能重复叠加", async () => {
		const f = await scenario();
		// 同月内从 11 月 1 日改到 2 日，成员、会话、月累计及候选集合均不变。
		const boundary = 86_400;
		f.at(boundary - 2);
		await f.run("fallback");
		f.finish({ id: "late", end: boundary + 20 }, 20);
		await f.session("today");
		await f.run("today", "today");
		f.finish({ id: "today", start: boundary + 22, end: boundary + 52 }, 30, "today");
		await f.service.member(member);
		expect(await f.service.template(f.template)).toMatchObject({
			active_seconds: { used: 50 },
			day_state: { active_seconds: { used: 30 } },
		});

		await f.member("member_b");
		await f.session("other", "member_b");
		await f.service.setTemplate(f.template, { ...unlimited, daily_active_seconds: 50 }, "admin");
		f.amend({ id: "late", start: boundary, end: boundary + 20 });
		const preview = UsageCollectionService.prototype.previewTemplateSessions;
		const interrupted = vi
			.spyOn(UsageCollectionService.prototype, "previewTemplateSessions")
			.mockImplementationOnce(async function (this: UsageCollectionService, ...args) {
				await preview.apply(this, args);
				expect(args[1].preview.get("s")?.daySeconds).toBe(20);
				// B 已计算增量，A 先完成调账。模板汇总若再次加这笔预览，会被错误地算成 70 秒。
				await f.service.member(member);
			});
		try {
			await expect(f.run("other", "other")).rejects.toMatchObject({
				code: "quota_exceeded",
				details: { scope: "template", metric: "active_seconds", period: "day", used: 50 },
			});
			expect(interrupted).toHaveBeenCalledTimes(2);
		} finally {
			interrupted.mockRestore();
		}
		expect((await f.store.agentDayTotals(f.entry, "2026-11-01")).active_seconds).toBe(0);
		expect((await f.store.agentDayTotals(f.entry, "2026-11-02")).active_seconds).toBe(50);
		expect((await f.store.agentTotals(f.entry, "2026-11")).active_seconds).toBe(50);
		await expect(f.run("other", "other")).rejects.toMatchObject({
			code: "quota_exceeded",
			details: { scope: "template", metric: "active_seconds", period: "day", used: 50 },
		});
		expect(f.send).toHaveBeenCalledTimes(2);
	});
});

function deletion(f: Scenario, database = f.db) {
	const db = createSqliteDatabase(database);
	const sessionIndex = createSessionIndexFixture(db);
	const usageLimits = f.make(database);
	return {
		usageLimits,
		deletions: new SessionDeletionService({
			db,
			sessionIndex,
			messages: createMemorySessionMessageStore(),
			flushMessages: async () => {},
			gateway: f.gateway,
			history: new SessionHistoryService(f.gateway),
			buffers: createEventBufferRegistry(),
			memberUsage: new MemberUsageService(
				new SessionUsageSnapshotService(db),
				new MemberDirectoryService(db),
				f.gateway,
				sessionIndex,
				db,
			),
			usageLimits,
		}),
	};
}

it("删除前模板账写入失败要回滚成员账和运行段，Token 未核平也不能删除，重试成功仅记一次", async () => {
	const f = await scenario();
	f.at(0);
	await f.run("first");
	f.finish({ id: "first", start: 0, end: 10 }, 10);
	const remove = vi.spyOn(f.gateway, "deleteSession").mockResolvedValue(undefined);
	const { deletions } = deletion(f);
	// 模板日账在运行段和成员日月账之后写入，故障可验证整笔事务是否一起回滚。
	f.db.exec(
		"CREATE TRIGGER fail_day BEFORE INSERT ON kit_usage_limit_agent_days BEGIN SELECT RAISE(ABORT, 'disk error'); END",
	);
	const failure = { details: { stage: "capture" }, retryable: true };
	await expect(deletions.remove("s", Promise.resolve())).rejects.toMatchObject(failure);
	expect(remove).not.toHaveBeenCalled();
	await expectLedgers(f, 0, 0);
	f.db.exec("DROP TRIGGER fail_day");

	f.details.set("s", detail("s", 10, 0, 10));
	await expect(deletions.remove("s", Promise.resolve())).rejects.toMatchObject(failure);
	expect(remove).not.toHaveBeenCalled();
	f.events.get("s")!.push({
		type: "model_request_end",
		event_id: "model",
		created_at: iso(9),
		content: [{ type: "data", data: { input_tokens: 10, output_tokens: 0 } }],
	});
	await deletions.remove("s", Promise.resolve());
	expect(remove).toHaveBeenCalledOnce();
	await expectLedgers(f, 0, 10);
	expect((await f.store.memberDayTotals(member, today)).tokens).toBe(10);
});

it("时长仍缺失但 Token 已核平，删除结果未知时重启确认远端缺失，保留小计和缺口并停止远端补采", async () => {
	const f = await scenario();
	f.at(0);
	await f.run("first");
	f.finish({ id: "first", start: 0, end: 10 }, 10);
	await f.run("second");
	f.finish({ id: "second", end: 20 });
	const remove = vi.spyOn(f.gateway, "deleteSession").mockImplementation(async () => {
		f.details.delete("s");
		f.get.mockRejectedValueOnce(new Error("read timeout"));
		throw new Error("response lost");
	});
	await expect(deletion(f).deletions.remove("s", Promise.resolve())).rejects.toMatchObject({
		details: { stage: "delete", deletion_uncertain: true },
	});
	expect(remove).toHaveBeenCalledOnce();
	expect((await f.snapshots.get("s"))?.finalized_at).toBeTruthy();

	const reopened = await openDatabase(f.dataDir);
	cleanup.push(() => reopened.close());
	const { deletions, usageLimits } = deletion(f, reopened);
	f.get.mockClear();
	f.history.mockClear();
	// 重启后仍处于 uncertain，迟到的实时帧、后台补采和共享模板预览都不能改写封存账。
	const stream = f.make(reopened);
	stream.enqueueUsage("s", status({ id: "late", start: 12, end: 20 }));
	stream.enqueueUsage("s");
	await stream.onModuleDestroy();
	await f.member("member_b");
	await f.session("probe", "member_b");
	await usageLimits.setTemplate(f.template, { ...unlimited, daily_tokens: 500 }, "admin");
	expect((await usageLimits.member("member_b", { sessionId: "probe" })).template_available).toBe(true);
	const during = await usageLimits.member(member);
	expect(during.tokens).toMatchObject({ used: 0, status: "ok" });
	expect(during.day_state.active_seconds).toMatchObject({ used: 10, incomplete: true });
	expect(f.get).not.toHaveBeenCalledWith("s");
	expect(f.history.mock.calls.some(([session]) => session === "s")).toBe(false);
	await deletions.remove("s", Promise.resolve());
	expect(remove).toHaveBeenCalledOnce();
	f.get.mockClear();
	f.history.mockClear();
	const partial = { used: 10, incomplete: true };
	for (const view of [await usageLimits.member(member), await usageLimits.template(f.template)]) {
		expect(view.active_seconds).toMatchObject(partial);
		expect(view.day_state.active_seconds).toMatchObject(partial);
	}
	await usageLimits.setPolicy({ ...unlimited, monthly_active_seconds: 10 }, "admin");
	await f.session("another");
	await expect(f.run("more", "another")).rejects.toMatchObject({
		code: "quota_exceeded",
		details: { metric: "active_seconds", used: 10 },
	});
	await expectLedgers(f, 0, 10);
	expect(f.get).not.toHaveBeenCalledWith("s");
	// 保留另一个待采会话作对照，证明后台任务实际运行且跳过了已删除会话。
	await f.run("probe", "probe");
	f.get.mockClear();
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	try {
		f.at(86_400);
		await usageLimits.onModuleInit();
		await vi.advanceTimersByTimeAsync(0);
		expect(f.get).toHaveBeenCalledWith("probe");
		expect(f.get).not.toHaveBeenCalledWith("s");
		expect(f.history.mock.calls.some(([session]) => session === "s")).toBe(false);
		expect(remove).toHaveBeenCalledOnce();
	} finally {
		await usageLimits.onModuleDestroy();
		vi.useRealTimers();
	}
});
