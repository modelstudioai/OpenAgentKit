import type { SessionEvent } from "@openagentkit/sdk/protocol";
import { expect, it, vi } from "vitest";
import { MemberDirectoryService } from "../src/service/shared/member-directory.ts";
import { MemberUsageService } from "../src/service/shared/member-usage.ts";
import { SessionDeletionService } from "../src/service/shared/session/session-deletion.ts";
import { SessionHistoryService } from "../src/service/shared/session/session-history.ts";
import { createSqliteDatabase } from "../src/store/sqlite.ts";
import { createEventBufferRegistry } from "../src/utils/event-buffer.ts";
import { detail, entryId, listing, setup, unlimited } from "./helpers/usage-limits.ts";

const echo: SessionEvent = { event_id: "B", type: "message", role: "user", metadata: { kit_delivery: "next_turn" } };
const running: SessionEvent = { event_id: "running-B", type: "session_status", metadata: { status: "running" } };

/** A 在 10 月受理，11 月排 B。A 结束累计 200，B 结束累计 500。 */
async function acrossMonth(sample = true) {
	const f = await setup();
	const template = await listing(f.db);
	await f.run("A");
	f.time("2026-11-01T00:01:00.000Z");
	await f.service.runSend("s", { text: "下一项", delivery: "next_turn" }, undefined, async () => ({
		event_ids: ["B"],
	}));
	f.complete();
	if (sample) await f.service.member("member_a");
	const finish = (...events: SessionEvent[]) => {
		f.events.get("s")!.push(...events);
		f.complete("s", 300, 200, 5);
	};
	return { ...f, template, finish };
}

type Fixture = Awaited<ReturnType<typeof acrossMonth>>;

async function checkSplit(f: Fixture) {
	for (const [month, tokens] of [
		["2026-10", 200],
		["2026-11", 300],
	] as const) {
		const expected = { tokens, active_seconds: tokens / 100, tokens_unknown: 0, active_seconds_unknown: 0 };
		expect(await f.store.totals("member_a", month)).toEqual(expected);
		expect(await f.store.agentTotals(entryId(f.db)!, month)).toEqual(expected);
	}
}

it("新轮用户回显缺少投递标记时，仍能按已受理事件与运行证据分月", async () => {
	const f = await acrossMonth();
	f.finish({ ...echo, metadata: { event_status: "completed" } }, running);
	await f.service.member("member_a");
	await checkSplit(f);
});

it.each([true, false])("排队项在旧轮原位回显时不抢记旧月，补齐后恢复分摊（保留投递标记 %s）", async (tagged) => {
	const f = await acrossMonth();
	const events = f.events.get("s")!;
	events.splice(-1, 0, { ...echo, metadata: { ...(tagged && echo.metadata), event_status: "completed" } });
	events.push(running);
	f.details.set("s", { ...detail("s", 210, 90, 3), status: "running" });
	const before = await f.store.session("s");
	expect((await f.service.member("member_a")).tokens.status).toBe("unavailable");
	expect(await f.store.session("s")).toEqual(before);
	f.finish();
	expect((await f.service.member("member_a")).tokens.status).toBe("unavailable");
	expect(await f.store.session("s")).toEqual(before);
	events.splice(
		events.findIndex((event) => event.event_id === "B"),
		1,
	);
	events.splice(-1, 0, echo);
	await f.service.member("member_a");
	await checkSplit(f);
});

function deletionService(f: Fixture, flushMessages: () => Promise<void>) {
	const db = createSqliteDatabase(f.db);
	const memberUsage = new MemberUsageService(f.snapshots, new MemberDirectoryService(db), f.gateway, f.index, db);
	const deletion = new SessionDeletionService({
		db,
		gateway: f.gateway,
		sessionIndex: f.index,
		buffers: createEventBufferRegistry(),
		history: new SessionHistoryService(f.gateway),
		memberUsage,
		usageLimits: f.service,
		messages: { deleteSession: async () => {} },
		flushMessages,
	});
	f.gateway.deleteSession = vi.fn(async (id: string) => {
		f.details.delete(id);
		f.events.delete(id);
	});
	return deletion;
}

it("先删除再查用量仍按原轮和排队轮分月，删除重试和后续采集不重复记账", async () => {
	const f = await acrossMonth();
	f.finish(echo, running);
	const deletion = deletionService(f, vi.fn(async () => {}).mockRejectedValueOnce(Error("offline")));
	await expect(deletion.remove("s", Promise.resolve())).rejects.toMatchObject({ code: "conflict" });
	expect(f.gateway.deleteSession).not.toHaveBeenCalled();
	await deletion.remove("s", Promise.resolve());
	expect(f.gateway.deleteSession).toHaveBeenCalledOnce();
	await f.make().member("member_a");
	await checkSplit(f);
	await f.service.setPolicy({ ...unlimited, monthly_tokens: 250 }, "admin");
	await f.session("next");
	await expect(f.run("after-delete", "next")).rejects.toMatchObject({ code: "quota_exceeded", details: { used: 300 } });
});

function delayedEvidence(events: SessionEvent[], mode: string) {
	if (mode === "缺运行") return { visible: [echo], late: [running] };
	if (mode === "只有终态") return { visible: [], late: [running, echo] };
	if (mode === "复用 ID" || mode === "复用 ID 且去重") {
		const first = events.find((event) => event.metadata?.status === "running")!;
		first.created_at = "2026-10-31T23:59:00Z";
		if (mode === "复用 ID 且去重") events.splice(events.indexOf(first), 1);
		return { visible: [{ ...first, created_at: "2026-11-01T00:02:00Z" }], late: [echo] };
	}
	return { visible: [{ ...running, metadata: { status: mode } }], late: [echo] };
}

it.each(["缺运行", "只有终态", "复用 ID", "复用 ID 且去重", "running", "busy", "in_progress"])(
	"排队轮终态先于完整证据，限额预览和删除均等待补全（%s）",
	async (mode) => {
		const f = await acrossMonth();
		const { visible, late } = delayedEvidence(f.events.get("s")!, mode);
		f.finish(...visible);
		const before = await f.store.session("s");
		await f.member("member_b");
		await f.session("other", "member_b");
		await f.service.setTemplate(f.template, { ...unlimited, monthly_tokens: 250 }, "admin");
		await expect(f.run("unknown", "other")).rejects.toMatchObject({
			code: "conflict",
			details: { scope: "template", usage_unavailable: true },
		});
		expect((await f.service.member("member_a")).tokens.status).toBe("unavailable");
		expect(await f.store.session("s")).toEqual(before);
		const deletion = deletionService(f, async () => {});
		await expect(deletion.remove("s", Promise.resolve())).rejects.toMatchObject({ code: "conflict", retryable: true });
		expect(f.gateway.deleteSession).not.toHaveBeenCalled();
		f.events.get("s")!.splice(-1, 0, ...late);
		const recovered = f.make();
		await recovered.member("member_a");
		await checkSplit(f);
		await expect(f.run("known", "other")).rejects.toMatchObject({
			code: "quota_exceeded",
			details: { scope: "template", used: 300 },
		});
		await deletion.remove("s", Promise.resolve());
		expect(f.gateway.deleteSession).toHaveBeenCalledOnce();
		await checkSplit(f);
	},
);

it.each(["running", "输入回显", "详情和输入回显"])(
	"排队轮缺少 %s 时普通发送不覆盖原基线，补齐后成员和模版日账一致",
	async (missing) => {
		const f = await acrossMonth();
		f.finish(missing === "running" ? echo : running);
		const before = await f.store.session("s");
		if (missing === "详情和输入回显") f.get.mockRejectedValueOnce(Error("offline"));
		const next = await f.run("C");
		expect(await f.store.session("s")).toEqual(before);
		// 后来收到的普通消息与 running 不能代替 B 的证据。
		f.complete("s", 400, 300, 7);
		expect((await f.make().member("member_a")).tokens.status).toBe("unavailable");
		expect(await f.store.session("s")).toEqual(before);
		const events = f.events.get("s")!;
		const c = events.findIndex((event) => event.event_id === next.event_ids[0]);
		events.splice(c - 1, 0, missing === "running" ? running : echo);
		await f.member("member_b");
		await f.session("other", "member_b");
		const limits = { ...unlimited, daily_tokens: 600 };
		await f.service.setTemplate(f.template, limits, "admin");
		await expect(f.run("other", "other")).rejects.toMatchObject({
			code: "quota_exceeded",
			details: { period: "day", scope: "template", used: 700 },
		});
		await f.service.resetTemplate(f.template, "admin");
		await f.service.setPolicy(limits, "admin");
		await f.session("later");
		await expect(f.run("later", "later")).rejects.toMatchObject({
			code: "quota_exceeded",
			details: { period: "day", used: 700 },
		});
		await f.make().member("member_a");
		expect(await f.store.memberDayTotals("member_a", "2026-11-01")).toEqual({ tokens: 700, active_seconds: 7 });
		expect(await f.store.agentDayTotals(entryId(f.db)!, "2026-11-01")).toEqual({ tokens: 700, active_seconds: 7 });
		for (const [month, tokens] of [
			["2026-10", 200],
			["2026-11", 500],
		] as const) {
			expect(await f.store.totals("member_a", month)).toMatchObject({ tokens, tokens_unknown: 0 });
			expect(await f.store.agentTotals(entryId(f.db)!, month)).toMatchObject({ tokens, tokens_unknown: 0 });
		}
	},
);

it("分界未决期间再跨月普通发送，后续月份也受模版预览保护，日账按确认日入账", async () => {
	const f = await acrossMonth();
	f.finish(echo);
	f.time("2026-12-01T00:01:00.000Z");
	await f.run("C");
	f.complete("s", 400, 300, 7);
	await f.member("member_b");
	await f.session("other", "member_b");
	await f.service.setTemplate(f.template, { ...unlimited, daily_tokens: 400 }, "admin");
	await expect(f.run("unconfirmed", "other")).rejects.toMatchObject({
		code: "conflict",
		details: { scope: "template", usage_unavailable: true },
	});
	const events = f.events.get("s")!;
	events.splice(events.indexOf(echo) + 1, 0, running);
	await expect(f.run("confirmed", "other")).rejects.toMatchObject({
		code: "quota_exceeded",
		details: { period: "day", scope: "template", used: 500 },
	});
	const view = await f.make().member("member_a");
	expect(view.day_state.tokens.used).toBe(500);
	expect(view.tokens.status).toBe("unavailable");
	expect((await f.store.session("s"))?.admission_month).toBe("2026-12");
});

it("旧版已删除会话只有累计快照，不能把跨月增量全记到旧月或误放行", async () => {
	const f = await acrossMonth();
	await f.snapshots.syncMember("member_a");
	await f.snapshots.finalize("s", { input_tokens: 300, output_tokens: 200, active_seconds: 5 }, "idle");
	await f.snapshots.markDeleted("s");
	f.events.delete("s");
	f.details.delete("s");
	await f.service.setPolicy({ ...unlimited, monthly_tokens: 250 }, "admin");
	await f.session("next");
	await expect(f.run("next", "next")).rejects.toMatchObject({ code: "conflict", details: { usage_unavailable: true } });
	expect(await f.store.totals("member_a", "2026-10")).toMatchObject({ tokens: 200, tokens_unknown: 1 });
	expect(await f.store.agentTotals(entryId(f.db)!, "2026-11")).toMatchObject({ tokens_unknown: 1 });
});

it.each(["未查询", "已查询", "补采期间查询"])(
	"共享模版准入不依赖其他成员是否已查询跨月排队用量（%s）",
	async (mode) => {
		const f = await acrossMonth();
		f.finish(echo, running);
		await f.service.setTemplate(f.template, { ...unlimited, monthly_tokens: 250 }, "admin");
		await f.member("member_b");
		await f.session("other", "member_b");
		if (mode === "已查询") await f.service.member("member_a");
		if (mode === "补采期间查询") {
			let sampled = false;
			f.get.mockImplementation(async (id) => {
				if (id === "s" && !sampled) {
					sampled = true;
					await f.service.member("member_a");
				}
				return f.details.get(id) ?? null;
			});
		}
		await expect(f.run("other", "other")).rejects.toMatchObject({
			code: "quota_exceeded",
			details: { scope: "template", used: 300 },
		});
		expect(f.send).toHaveBeenCalledOnce();
		if (mode === "未查询") expect((await f.store.session("s"))?.admission_month).toBe("2026-10");
		await f.service.member("member_a");
		await checkSplit(f);
	},
);

it.each(["先 running", "先回显"])("切轮证据未齐时查询不改变月账和采集基线（%s）", async (order) => {
	const f = await acrossMonth();
	const statusFirst = order === "先 running";
	f.events.get("s")!.push(statusFirst ? running : echo);
	f.details.set("s", { ...detail("s", 210, 90, 3), status: "running" });
	const before = await f.store.session("s");
	expect((await f.service.member("member_a")).tokens.status).toBe("unavailable");
	expect(await f.store.session("s")).toEqual(before);
	f.time("2026-11-02T00:01:00.000Z");
	f.finish(statusFirst ? echo : running);
	await f.make().member("member_a");
	await checkSplit(f);
	expect(await f.store.memberDayTotals("member_a", "2026-11-01")).toMatchObject({ tokens: 200 });
	expect(await f.store.memberDayTotals("member_a", "2026-11-02")).toMatchObject({ tokens: 300 });
});

it("先见运行详情再见两轮终态，等用户回显补齐后仍按原分界入账", async () => {
	const f = await acrossMonth();
	f.details.set("s", { ...detail("s", 210, 90, 3), status: "running" });
	expect((await f.service.member("member_a")).tokens.status).toBe("unavailable");
	f.finish(running);
	expect((await f.service.member("member_a")).tokens.status).toBe("unavailable");
	f.events.get("s")!.splice(-1, 0, echo);
	await f.make().member("member_a");
	await checkSplit(f);
});

it.each([true, false])("跨月排队刚启动时暂缺累计，恢复后仍按确认日计入完整增量（已采样 %s）", async (sample) => {
	const f = await acrossMonth(sample);
	f.events.get("s")!.push(echo, running);
	f.details.set("s", { session_id: "s", status: "running" });
	expect((await f.service.member("member_a")).day_state.tokens.status).toBe("unavailable");
	f.finish();
	await f.member("member_b");
	await f.session("other", "member_b");
	const limits = { ...unlimited, daily_tokens: 250 };
	await f.service.setTemplate(f.template, limits, "admin");
	await expect(f.run("other", "other")).rejects.toMatchObject({
		code: "quota_exceeded",
		details: { period: "day", scope: "template", used: 500 },
	});
	await f.service.setPolicy(limits, "admin");
	await expect(f.run("third")).rejects.toMatchObject({
		code: "quota_exceeded",
		details: { period: "day", used: 500 },
	});
	const expected = { tokens: 500, active_seconds: 5 };
	expect(await f.store.memberDayTotals("member_a", "2026-11-01")).toEqual(expected);
	expect(await f.store.agentDayTotals(entryId(f.db)!, "2026-11-01")).toEqual(expected);
	if (sample) await checkSplit(f);
	else expect((await f.service.member("member_a")).tokens.status).toBe("unavailable");
});

it.each(["已采样但历史仍为旧终态", "未采样且新轮缺少用户回显"])(
	"跨月排队完成，%s时不把新累计归入旧月",
	async (mode) => {
		const sampled = mode === "已采样但历史仍为旧终态";
		const f = await acrossMonth(sampled);
		if (sampled) f.details.set("s", detail("s", 300, 200, 5));
		else f.finish(running);
		await f.member("member_b");
		await f.session("other", "member_b");
		await f.service.setTemplate(f.template, { ...unlimited, monthly_tokens: 250 }, "admin");
		await expect(f.run("other", "other")).rejects.toMatchObject({
			code: "conflict",
			details: { usage_unavailable: true, scope: "template" },
		});
		const before = await f.store.session("s");
		expect((await f.service.member("member_a")).tokens.status).toBe("unavailable");
		expect(await f.store.session("s")).toEqual(before);
		if (sampled) f.finish(echo, running);
		else f.events.get("s")!.splice(-1, 0, echo);
		const current = await f.make().member("member_a");
		expect(current.day_state.tokens.used).toBe(500);
		if (sampled) await checkSplit(f);
		else {
			expect(current.tokens.status).toBe("unavailable");
			for (const month of ["2026-10", "2026-11"]) {
				expect(await f.store.totals("member_a", month)).toMatchObject({ tokens: 0, tokens_unknown: 1 });
				expect(await f.store.agentTotals(entryId(f.db)!, month)).toMatchObject({ tokens: 0, tokens_unknown: 1 });
			}
		}
	},
);

it("共享模版缺少旧轮分界采样时不能按零用量准入，独立日限额仍能判断", async () => {
	const f = await acrossMonth(false);
	f.finish(echo, running);
	await f.member("member_b");
	await f.session("other", "member_b");
	await f.service.setTemplate(f.template, { ...unlimited, monthly_tokens: 1000 }, "admin");
	await expect(f.run("unknown", "other")).rejects.toMatchObject({ code: "conflict" });
	await f.service.setTemplate(f.template, { ...unlimited, daily_tokens: 500 }, "admin");
	await expect(f.run("daily", "other")).rejects.toMatchObject({
		code: "quota_exceeded",
		details: { period: "day", used: 500 },
	});
	expect((await f.store.session("s"))?.admission_month).toBe("2026-10");
});

it("月界不可拆分时仅日限额仍按已核实的采集日增量检查，次日恢复", async () => {
	const f = await acrossMonth(false);
	f.finish(echo, running);
	await f.service.setPolicy({ ...unlimited, daily_tokens: 500, daily_active_seconds: 5 }, "admin");
	const view = await f.service.member("member_a");
	expect(view.tokens.status).toBe("unavailable");
	expect(view.day_state).toMatchObject({
		tokens: { used: 500, status: "exceeded" },
		active_seconds: { used: 5, status: "exceeded" },
	});
	await expect(f.run("blocked")).rejects.toMatchObject({
		code: "quota_exceeded",
		details: { period: "day", used: 500 },
	});
	f.time("2026-11-02T01:00:00.000Z");
	expect((await f.service.member("member_a")).day_state.tokens.used).toBe(0);
	await expect(f.run("tomorrow")).resolves.toHaveProperty("event_ids");
});
