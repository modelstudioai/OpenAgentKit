import type { SessionEvent } from "@openagentkit/sdk/protocol";
import { describe, expect, it, vi } from "vitest";
import { GatewaySendRejectedError } from "../src/gateway/shared/send-error.ts";
import { UsageCollectionService } from "../src/service/shared/usage/usage-collection.ts";
import { listing, setup, unlimited } from "./helpers/usage-scenario.ts";

const cutover = "2026-10-01T16:00:00.000Z";
const october = "2026-10-30T03:00:00.000Z";
const november = "2026-11-01T03:00:00.000Z";

function charge(id: string, at: string, input: number): SessionEvent {
	return {
		event_id: id,
		type: "model_request_end",
		created_at: at,
		content: [{ type: "data", data: { input_tokens: input, output_tokens: 0 } }],
	};
}

async function missingDuration(legacy = false) {
	const f = await setup(cutover);
	if (legacy)
		f.db
			.prepare("INSERT INTO kit_usage_calendar (id,cutover_at) VALUES ('duration_v1',?)")
			.run("2026-12-01T16:00:00.000Z");
	f.time(october);
	await f.run("previous");
	f.events.get("s")!.push(charge("previous-model", october, 35));
	f.complete("s", 35, 0, 0);
	f.details.set("s", { ...f.details.get("s")!, stats: undefined });
	f.time(november);
	return f;
}

describe("用量准入的并发和周期边界", () => {
	it("共享模版预览期间另一成员入账，拒绝使用过期预览，重试不重复计算", async () => {
		const f = await setup(cutover);
		f.time(october);
		const template = await listing(f.db);
		await f.member("member_b");
		await f.session("sb", "member_b");
		await f.run("a");
		f.events.get("s")!.push(charge("model-a", october, 70));
		f.complete("s", 70, 0, 2);
		await f.service.setTemplate(template, { ...unlimited, daily_tokens: 100 }, "admin");

		// 精确安排 A 在 B 已读到 70 Token 增量、还未读取条目汇总时完成记账。
		const preview = UsageCollectionService.prototype.previewTemplateSessions;
		const pending = vi
			.spyOn(UsageCollectionService.prototype, "previewTemplateSessions")
			.mockImplementationOnce(async function (this: UsageCollectionService, ...args) {
				await preview.apply(this, args);
				expect(args[1].preview.get("s")?.dayTokens).toBe(70);
				await f.service.member("member_a");
			});
		try {
			await expect(f.run("b", "sb")).rejects.toMatchObject({ code: "conflict", retryable: true });
		} finally {
			pending.mockRestore();
		}
		expect(f.send).toHaveBeenCalledOnce();
		expect((await f.service.template(template)).day_state.tokens).toMatchObject({ used: 70, remaining: 30 });
		await expect(f.run("b", "sb")).resolves.toHaveProperty("event_ids");
		expect(f.send).toHaveBeenCalledTimes(2);
	});

	it.each([true, false])("跨月前取不到时长，恢复的累计不能全部记到新一天，保留旧时长口径=%s", async (legacy) => {
		const f = await missingDuration(legacy);
		await expect(f.run("next")).resolves.toHaveProperty("event_ids");
		f.events.get("s")!.push(charge("new-model", november, 10));
		f.complete("s", 45, 0, 93);
		const period = {
			tokens: { used: 10, status: "ok" },
			active_seconds: legacy
				? { used: null, status: "unavailable" }
				: { used: 0, status: "ok", incomplete: true, provisional_seconds: 0 },
		};
		expect(await f.service.member("member_a")).toMatchObject({ ...period, day_state: period });
	});

	it("跨月请求明确被拒绝后，恢复的时长归旧轮，新日和新月不遗留未知标记", async () => {
		const f = await missingDuration();
		f.send.mockRejectedValueOnce(new GatewaySendRejectedError(403));
		await expect(f.run("rejected")).rejects.toMatchObject({ details: { request_rejected: true } });
		f.complete("s", 35, 0, 90);
		const period = { tokens: { used: 0 }, active_seconds: { used: 0, status: "ok" } };
		expect(await f.service.member("member_a")).toMatchObject({ ...period, day_state: period });
		expect(await f.store.memberDayTotals("member_a", "2026-10-30")).toMatchObject({ active_seconds: 90 });
	});

	it("旧账审批跨切换点后按原消息受理的 UTC 日和月校验时长，后续审批不能改变归属", async () => {
		const f = await setup("2026-10-31T16:00:00.000Z");
		f.time("2026-10-30T23:30:00.000Z");
		await f.run("original");
		f.complete("s", 120, 80, 60);
		f.details.set("s", { ...f.details.get("s")!, stop_reason: { type: "requires_action" } });
		expect((await f.service.member("member_a")).day_state.active_seconds.used).toBe(60);
		f.time("2026-10-31T01:00:00.000Z");
		await f.service.runApproval("s", { batch_id: "b", call_id: "first", result: "allow" }, async () => ({
			event_ids: ["first-approval"],
		}));

		f.time("2026-10-31T16:05:00.000Z");
		const submit = vi.fn(async () => ({ event_ids: ["second-approval"] }));
		const approve = () => f.service.runApproval("s", { batch_id: "b", call_id: "second", result: "allow" }, submit);
		await f.service.setPolicy({ ...unlimited, monthly_active_seconds: 60 }, "admin");
		await expect(approve()).rejects.toMatchObject({
			code: "quota_exceeded",
			details: { metric: "active_seconds", month: "2026-10", used: 60 },
		});
		await f.service.setPolicy({ ...unlimited, daily_active_seconds: 60 }, "admin");
		await expect(approve()).rejects.toMatchObject({
			code: "quota_exceeded",
			details: { metric: "active_seconds", day: "2026-10-30", used: 60 },
		});
		expect(submit).not.toHaveBeenCalled();
	});
});
