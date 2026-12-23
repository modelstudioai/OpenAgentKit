import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { KitError } from "@openagentkit/sdk/protocol";
import { ApiError } from "@openagentpack/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KitSessionDeletionsEntity } from "../src/entity/tables/kit-session-deletions.entity.ts";
import type { GatewaySessionInfo } from "../src/gateway/types.ts";
import { SessionHistoryService } from "../src/service/shared/session/session-history.ts";
import { SessionRuntimeService } from "../src/service/shared/session/session-runtime.ts";
import { SessionService } from "../src/service/shared/session/sessions.ts";
import { openDatabase } from "../src/store/db.ts";
import { createMemorySessionMessageStore } from "../src/store/session-messages.ts";
import { createSqliteDatabase } from "../src/store/sqlite.ts";
import { testConfig } from "./helpers/config.ts";
import { loginHeaders, readLogin, testHeaders } from "./helpers/cookie.ts";
import { createTestApp as createApp } from "./helpers/http.ts";
import { createKitServices } from "./helpers/services.ts";

const close: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	vi.restoreAllMocks();
	for (const fn of close.splice(0).reverse()) await fn();
});
const usage = { input_tokens: 120, output_tokens: 80, cache_read_input_tokens: 40, cache_creation_input_tokens: 0 };
const stats = { active_seconds: 2, duration_seconds: 3 };
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((yes) => {
		resolve = yes;
	});
	return { promise, resolve };
}
function savedDeletion(db: DatabaseSync, sessionId: string) {
	return createSqliteDatabase(db).read((manager) =>
		manager.findOneBy(KitSessionDeletionsEntity, { session_id: sessionId }),
	);
}
async function setup(messages?: ReturnType<typeof createMemorySessionMessageStore>) {
	const directory = mkdtempSync(join(tmpdir(), "kit-usage-delete-"));
	const db = await openDatabase(directory);
	close.push(() => {
		db.close();
		rmSync(directory, { recursive: true, force: true });
	});
	const config = testConfig({
		KIT_GATEWAY: "mock",
		KIT_DATA_DIR: directory,
		FIXTURE_MACHINE: "test-admin",
		KIT_MONGODB_URL: "off",
	});
	const services = createKitServices(config, db, { messages });
	const { member } = await services.members.create(
		{
			username: "owner",
			display_name: "Owner",
			password_mode: "custom",
			password: "Usage!Delete2026",
		},
		"admin:test",
	);
	const create = () =>
		services.sessions.create({ subjectId: member.member_id, agentSlug: "assistant", remoteAgentId: "mock" });
	const session = await create();
	const database = createSqliteDatabase(db);
	const deletionConfig = { ...config, sessionDeletionTiming: { timeoutMs: 80, pollMs: 1 } };
	const sessions = new SessionService(
		services.gateway,
		new SessionHistoryService(services.gateway),
		services.buffers,
		services.sessionIndex,
		deletionConfig,
		services.metrics,
		services.memberUsage,
		services.usageLimits,
		database,
		new SessionRuntimeService(),
		services.sessionMessageSync,
	);
	close.push(async () => {
		await sessions.closeStreams();
		await services.sessions.closeStreams();
		await services.usageLimits.onModuleDestroy();
	});
	const snapshot = (status = "idle"): GatewaySessionInfo => ({
		session_id: session.session_id,
		status,
		stop_reason: { type: "end_turn" },
		usage,
		stats,
	});
	const restart = async () => {
		const reopened = await openDatabase(directory);
		close.push(() => reopened.close());
		const restored = createKitServices(config, reopened);

		return {
			services: restored,
			db: reopened,
			sessions: new SessionService(
				services.gateway,
				new SessionHistoryService(services.gateway),
				restored.buffers,
				restored.sessionIndex,
				deletionConfig,
				restored.metrics,
				restored.memberUsage,
				restored.usageLimits,
				createSqliteDatabase(reopened),
				new SessionRuntimeService(),
				restored.sessionMessageSync,
			),
		};
	};
	return {
		db,
		services,
		sessions,
		sessionId: session.session_id,
		member,
		snapshot,
		config,
		create,
		restart,
	};
}

async function setupMeteredDeletion() {
	const messages = createMemorySessionMessageStore();
	const t = await setup(messages);
	t.db.exec("INSERT INTO kit_usage_calendar (id, cutover_at) VALUES ('event_v1', '2020-01-01T16:00:00.000Z')");
	const { gateway, usageLimits } = t.services;
	await usageLimits.setPolicy(
		{ daily_tokens: 500, monthly_tokens: 2000, daily_active_seconds: null, monthly_active_seconds: null },
		"admin:test",
	);
	const input = { text: "approval", clientMessageId: "before-delete" };
	await usageLimits.runSend(t.sessionId, input, undefined, () => gateway.sendMessage(t.sessionId, input));
	return { ...t, messages };
}

// 保护真实的删除边界：Provider DELETE 之前已持久化数值；所有失败路径保留可恢复索引。
describe("成员会话删除前用量快照", () => {
	it("远端已删除、本地副本清理失败时查询用量，重试后仍保留日月账并能在新会话发送", async () => {
		const t = await setupMeteredDeletion();
		const { gateway, sessions, usageLimits } = t.services;
		const remove = vi.spyOn(gateway, "deleteSession");
		vi.spyOn(t.messages, "deleteSession").mockRejectedValueOnce(new Error("副本暂不可用"));
		await expect(sessions.delete(t.sessionId)).rejects.toMatchObject({
			details: { stage: "finalize", deletion_uncertain: false },
		});
		const read = vi.spyOn(gateway, "getSession");
		const during = await usageLimits.member(t.member.member_id);
		const other = await t.create();
		const next = { text: "新请求", clientMessageId: "next" };
		const send = vi.spyOn(gateway, "sendMessage").mockResolvedValue({ event_ids: ["next-event"] });
		// 最终快照可读，但删除尚未确认完成，不能提前结清旧请求。
		await expect(sessions.send(other.session_id, next)).rejects.toMatchObject({ code: "conflict" });
		expect(send).not.toHaveBeenCalled();
		expect(read).not.toHaveBeenCalledWith(t.sessionId);
		read.mockClear();
		await sessions.delete(t.sessionId);
		expect(remove).toHaveBeenCalledOnce();
		expect(read).toHaveBeenCalledExactlyOnceWith(t.sessionId);
		const after = await usageLimits.member(t.member.member_id);
		for (const view of [during, after]) {
			expect(view.day_state.tokens).toMatchObject({ used: 200, remaining: 300, status: "ok" });
			expect(view.tokens).toMatchObject({ used: 200, remaining: 1800, status: "ok" });
		}
		await expect(sessions.send(other.session_id, next)).resolves.toEqual({ event_ids: ["next-event"] });
		expect(send).toHaveBeenCalledOnce();
	});

	it("中断后已有最终快照但 Token 未核平，查询不能清除缺口或放行新消费", async () => {
		const t = await setupMeteredDeletion();
		const { gateway, sessions, usageLimits } = t.services;
		const remove = vi.spyOn(gateway, "deleteSession");
		vi.spyOn(gateway, "listEvents").mockRejectedValueOnce(new Error("补采失败"));
		await expect(sessions.delete(t.sessionId)).rejects.toMatchObject({ details: { stage: "capture" } });
		expect(remove).not.toHaveBeenCalled();
		expect(await t.services.memberUsage.hasFinalSnapshot(t.sessionId)).toBe(true);
		expect((await usageLimits.member(t.member.member_id)).tokens.status).toBe("unavailable");
		const other = await t.create();
		const send = vi.spyOn(gateway, "sendMessage");
		await expect(sessions.send(other.session_id, { text: "新请求", clientMessageId: "next" })).rejects.toMatchObject({
			code: "conflict",
			details: { usage_unavailable: true, metric: "tokens" },
		});
		expect(send).not.toHaveBeenCalled();
		await sessions.delete(t.sessionId);
		expect((await usageLimits.member(t.member.member_id)).tokens).toMatchObject({ used: 200, status: "ok" });
	});

	it("逐日用量封存失败保留会话，重试成功后才允许远端删除", async () => {
		const t = await setup();
		t.db.exec("INSERT INTO kit_usage_calendar (id, cutover_at) VALUES ('event_v1', '2020-01-01T16:00:00.000Z')");
		const { gateway, usageLimits } = t.services;
		const input = { text: "approval", clientMessageId: "before-delete" };
		await usageLimits.runSend(t.sessionId, input, undefined, () => gateway.sendMessage(t.sessionId, input));
		await gateway.interrupt(t.sessionId);
		vi.spyOn(gateway, "listEvents").mockRejectedValueOnce(new Error("private-provider-error"));
		const remove = vi.spyOn(gateway, "deleteSession");
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({
			code: "conflict",
			retryable: true,
			details: { stage: "capture" },
		});
		expect(remove).not.toHaveBeenCalled();
		expect(await t.services.sessionIndex.get(t.sessionId)).not.toBeNull();
		await t.sessions.delete(t.sessionId);
		expect(remove).toHaveBeenCalledOnce();
		expect(
			t.db.prepare("SELECT input_tokens, output_tokens FROM kit_usage_charges WHERE session_id = ?").all(t.sessionId),
		).toEqual([{ input_tokens: 120, output_tokens: 80 }]);
	});

	it("运行会话中断受理后仍等待，停止且快照提交后才删除；保存的统计可重开数据库读取", async () => {
		const t = await setup();
		let stopped = false;
		const acknowledged = deferred<void>();
		vi.spyOn(t.services.gateway, "getSession").mockImplementation(async () => t.snapshot(stopped ? "idle" : "running"));
		vi.spyOn(t.services.gateway, "interrupt").mockImplementation(async () => {
			acknowledged.resolve();
			return undefined;
		});
		const remove = vi.spyOn(t.services.gateway, "deleteSession").mockImplementation(async () => {
			const saved = t.db
				.prepare("SELECT input_tokens, finalized_at FROM kit_session_usage WHERE session_id=?")
				.get(t.sessionId);
			expect(saved?.input_tokens).toBe(120);
			expect(saved?.finalized_at).toBeTruthy();
		});
		const deleting = t.sessions.delete(t.sessionId);
		await acknowledged.promise;
		expect(remove).not.toHaveBeenCalled();
		stopped = true;
		await deleting;
		expect(remove).toHaveBeenCalledOnce();
		expect(await t.services.sessionIndex.get(t.sessionId)).toBeNull();
		expect((await t.services.memberUsage.summary(t.member.member_id)).metrics.input_tokens.value).toBe(120);
		expect((await t.services.memberUsage.summary(t.member.member_id)).deleted_session_count).toBe(1);
		const reopened = await openDatabase(t.config.dataDir);
		try {
			expect(
				reopened.prepare("SELECT output_tokens, deleted_at FROM kit_session_usage").get()?.deleted_at,
			).toBeTruthy();
		} finally {
			reopened.close();
		}
	});

	it.each([
		{ phase: "首次读取", status: null, interruptResult: undefined },
		{ phase: "中断请求后的详情核对", status: "running", interruptResult: "not_found" },
		{ phase: "中断成功后的轮询", status: "running", interruptResult: undefined },
		{ phase: "保存前重读", status: "idle", interruptResult: undefined },
	] as const)("$phase 确认会话不存在时，同一次删除清理索引并保留未知用量", async ({ status, interruptResult }) => {
		const t = await setup();
		const read = vi.spyOn(t.services.gateway, "getSession").mockResolvedValue(null);
		if (status) read.mockResolvedValueOnce(t.snapshot(status));
		const interrupt = vi.spyOn(t.services.gateway, "interrupt").mockResolvedValue(interruptResult);
		const remove = vi.spyOn(t.services.gateway, "deleteSession");

		await t.sessions.delete(t.sessionId);

		if (status === "running") expect(interrupt).toHaveBeenCalledExactlyOnceWith(t.sessionId, { checkNotFound: true });
		else expect(interrupt).not.toHaveBeenCalled();
		expect(remove).not.toHaveBeenCalled();
		expect(await t.services.sessionIndex.get(t.sessionId)).toBeNull();
		expect((await savedDeletion(t.db, t.sessionId))?.stage).toBe("deleted");
		await t.services.memberUsage.refresh(t.member.member_id, true);
		expect(await t.services.memberUsage.summary(t.member.member_id)).toMatchObject({
			session_count: 1,
			deleted_session_count: 1,
			metrics: { input_tokens: { value: null, covered_sessions: 0 } },
		});
	});

	it("归档缺失的未采集会话保留成员与 Agent 归属，明细不填写用量", async () => {
		const t = await setup();
		await t.services.gateway.deleteSession(t.sessionId);
		await t.sessions.archive(t.sessionId);
		expect(await t.services.sessionIndex.get(t.sessionId)).toBeNull();
		const memberId = t.member.member_id;
		expect((await t.services.memberUsage.list(memberId, { limit: 10 })).data).toEqual([
			{
				session_id: t.sessionId,
				member_id: memberId,
				agent_slug: "assistant",
				created_at: expect.any(String),
				deleted_at: expect.any(String),
				status: "deleted",
				collection_status: "not_found",
			},
		]);
	});

	it.each(["stop-rejected", "stop-timeout", "approval-pending", "missing-usage", "query-failed", "write-failed"])(
		"%s 不能调用远端删除，保留会话并提供可重试错误",
		async (mode) => {
			const t = await setup();
			vi.spyOn(t.services.gateway, "getSession").mockImplementation(async () => {
				if (mode === "query-failed") throw new Error("private-provider-error");
				if (mode === "missing-usage") return { session_id: t.sessionId, status: "idle" };
				if (mode === "approval-pending") return { ...t.snapshot(), stop_reason: { type: "requires_action" } };
				return t.snapshot(mode.startsWith("stop-") ? "running" : "idle");
			});
			vi.spyOn(t.services.gateway, "interrupt").mockImplementation(async () => {
				if (mode === "stop-rejected") throw new Error("private-provider-error");
				return undefined;
			});
			if (mode === "write-failed")
				t.db.exec(
					"CREATE TRIGGER fail_snapshot BEFORE UPDATE OF finalized_at ON kit_session_usage BEGIN SELECT RAISE(ABORT, 'disk failed'); END",
				);
			const remove = vi.spyOn(t.services.gateway, "deleteSession");
			const error = await t.sessions.delete(t.sessionId).catch((value: unknown) => value);
			expect(error).toBeInstanceOf(KitError);
			expect(error).toMatchObject({ retryable: true });
			expect((error as Error).message).toContain("重试");
			expect((error as Error).message).not.toContain("private-provider-error");
			expect(remove).not.toHaveBeenCalled();
			expect(await t.services.sessionIndex.get(t.sessionId)).not.toBeNull();
		},
	);

	it("首次采集失败且未发出中断或删除时释放保护，恢复后仍可发送", async () => {
		const t = await setup();
		const read = vi.spyOn(t.services.gateway, "getSession").mockResolvedValue({ ...t.snapshot(), usage: undefined });
		const interrupt = vi.spyOn(t.services.gateway, "interrupt");
		const remove = vi.spyOn(t.services.gateway, "deleteSession");
		const send = vi.spyOn(t.services.gateway, "sendMessage");
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({
			details: { stage: "capture", execution_stopped: true, deletion_uncertain: false },
		});
		expect(interrupt).not.toHaveBeenCalled();
		expect(remove).not.toHaveBeenCalled();
		expect(await t.services.sessionIndex.get(t.sessionId)).not.toBeNull();
		expect(await savedDeletion(t.db, t.sessionId)).toBeNull();
		expect(await t.services.memberUsage.hasFinalSnapshot(t.sessionId)).toBe(false);
		read.mockRestore();
		await expect(t.sessions.send(t.sessionId, { text: "恢复后继续对话" })).resolves.toMatchObject({
			event_ids: expect.arrayContaining([expect.any(String)]),
		});
		expect(send).toHaveBeenCalledWith(t.sessionId, { text: "恢复后继续对话" });
	});

	it("等待审批不能仅凭idle判为停止：详情无原因时读取主线程历史", async () => {
		const t = await setup();
		vi.spyOn(t.services.gateway, "getSession").mockResolvedValue({
			session_id: t.sessionId,
			status: "idle",
			usage,
			stats,
		});
		vi.spyOn(t.services.gateway, "listEvents").mockResolvedValue({
			next_page_token: null,
			events: [
				{
					event_id: "parent",
					type: "session_status",
					content: [
						{
							type: "data",
							data: {
								session_status: "idle",
								stop_reason: { type: "requires_action", pending_batch_id: "b", pending_call_ids: ["c"] },
							},
						},
					],
				},
				{
					event_id: "child",
					type: "thread_status",
					metadata: { session_thread_id: "sthr_child" },
					content: [{ type: "data", data: { thread_status: "idle" } }],
				},
			],
		});
		const interrupt = vi.spyOn(t.services.gateway, "interrupt").mockResolvedValue(undefined);
		const remove = vi.spyOn(t.services.gateway, "deleteSession");
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({ retryable: true });
		expect(interrupt).toHaveBeenCalledOnce();
		expect(remove).not.toHaveBeenCalled();
	});

	it("详情idle但主会话历史仍running时不能按无审批当作已停止", async () => {
		const t = await setup();
		vi.spyOn(t.services.gateway, "getSession").mockResolvedValue({
			session_id: t.sessionId,
			status: "idle",
			usage,
			stats,
		});
		vi.spyOn(t.services.gateway, "listEvents").mockResolvedValue({
			next_page_token: null,
			events: [
				{ event_id: "main", type: "session_status", content: [{ type: "data", data: { session_status: "running" } }] },
			],
		});
		vi.spyOn(t.services.gateway, "interrupt").mockResolvedValue(undefined);
		const remove = vi.spyOn(t.services.gateway, "deleteSession");
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({ retryable: true });
		expect(remove).not.toHaveBeenCalled();
		expect(await t.services.sessionIndex.get(t.sessionId)).not.toBeNull();
	});

	it("DELETE 返回 404 但会话仍在时保留索引和快照，重试成功后用量不叠加", async () => {
		const t = await setup(createMemorySessionMessageStore());
		vi.spyOn(t.services.gateway, "getSession").mockResolvedValue(t.snapshot());
		const remove = vi
			.spyOn(t.services.gateway, "deleteSession")
			.mockRejectedValueOnce(new ApiError(404, "route not found", "test"))
			.mockResolvedValueOnce();
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({
			retryable: true,
			details: { stage: "delete", deletion_uncertain: true },
		});
		expect(await t.services.sessionIndex.get(t.sessionId)).not.toBeNull();
		expect((await t.services.memberUsage.summary(t.member.member_id)).metrics.output_tokens.value).toBe(80);
		await t.sessions.delete(t.sessionId);
		expect(remove).toHaveBeenCalledTimes(2);
		expect((await t.services.memberUsage.summary(t.member.member_id)).metrics.output_tokens.value).toBe(80);
	});

	it("DELETE 连接错误后即使详情仍存在也保持保护，迟到删除后可显式恢复", async () => {
		const t = await setup();
		const read = vi.spyOn(t.services.gateway, "getSession").mockResolvedValue(t.snapshot());
		const remove = vi
			.spyOn(t.services.gateway, "deleteSession")
			.mockRejectedValue(new TypeError("connection reset after request transmission"));
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({ details: { deletion_uncertain: true } });
		expect(await t.services.sessionIndex.get(t.sessionId)).not.toBeNull();
		expect((await savedDeletion(t.db, t.sessionId))?.stage).toBe("uncertain");
		expect(await t.services.memberUsage.hasFinalSnapshot(t.sessionId)).toBe(true);
		await expect(t.sessions.send(t.sessionId, { text: "late execution" })).rejects.toMatchObject({ code: "conflict" });
		await expect(
			t.sessions.respondToolApproval(t.sessionId, { batch_id: "b", call_id: "c", result: "allow" }),
		).rejects.toMatchObject({ code: "conflict" });
		// 请求报错后远端才执行删除；重开数据库后仍禁止新执行，也不自动再次 DELETE。
		read.mockResolvedValue(null);
		const restarted = await t.restart();
		await expect(restarted.sessions.send(t.sessionId, { text: "after restart" })).rejects.toMatchObject({
			code: "conflict",
		});
		expect(remove).toHaveBeenCalledOnce();
		await restarted.sessions.delete(t.sessionId);
		expect(remove).toHaveBeenCalledOnce();
		expect(await restarted.services.sessionIndex.get(t.sessionId)).toBeNull();
		expect(await restarted.services.memberUsage.summary(t.member.member_id)).toMatchObject({
			deleted_session_count: 1,
			metrics: { input_tokens: { value: 120 } },
		});
	});

	it("DELETE 报错且 uncertain 落库失败时保留 deleting，重启后可确认远端删除并收尾", async () => {
		const t = await setup();
		const read = vi.spyOn(t.services.gateway, "getSession").mockResolvedValue(t.snapshot());
		const remove = vi.spyOn(t.services.gateway, "deleteSession").mockRejectedValue(new TypeError("connection reset"));
		t.db.exec(`CREATE TRIGGER fail_uncertain BEFORE UPDATE OF stage ON kit_session_deletions
			WHEN NEW.stage = 'uncertain' BEGIN SELECT RAISE(ABORT, 'disk failed'); END`);
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({
			details: { stage: "delete", deletion_uncertain: true },
		});
		expect(remove).toHaveBeenCalledOnce();
		const restarted = await t.restart();
		expect(await restarted.services.sessionIndex.get(t.sessionId)).not.toBeNull();
		expect((await savedDeletion(restarted.db, t.sessionId))?.stage).toBe("deleting");
		expect(await restarted.services.memberUsage.hasFinalSnapshot(t.sessionId)).toBe(true);
		await expect(restarted.sessions.send(t.sessionId, { text: "after restart" })).rejects.toMatchObject({
			code: "conflict",
			message: "会话正在删除或删除结果待确认，请先重试删除",
		});
		await expect(
			restarted.sessions.respondToolApproval(t.sessionId, { batch_id: "b", call_id: "c", result: "allow" }),
		).rejects.toMatchObject({ code: "conflict", message: "会话正在删除或删除结果待确认，请先重试删除" });
		t.db.exec("DROP TRIGGER fail_uncertain");
		read.mockResolvedValue(null);
		await restarted.sessions.delete(t.sessionId);
		expect(remove).toHaveBeenCalledOnce();
		expect(await restarted.services.sessionIndex.get(t.sessionId)).toBeNull();
		expect((await savedDeletion(restarted.db, t.sessionId))?.stage).toBe("deleted");
		expect(await restarted.services.memberUsage.summary(t.member.member_id)).toMatchObject({
			deleted_session_count: 1,
			metrics: { input_tokens: { value: 120 }, output_tokens: { value: 80 } },
		});
	});

	it.each(["uncertain", "deleting"] as const)(
		"从持久 %s 恢复时重新采集不能降级阶段，下一阶段落库失败后仍可重启收尾",
		async (stage) => {
			const t = await setup();
			// 直接恢复已发出 DELETE 的数据库，独立保护恢复边界，不依赖前一次连接错误的处理。
			await t.services.memberUsage.captureFinal(t.sessionId, t.snapshot());
			await createSqliteDatabase(t.db).write((manager) =>
				manager.upsert(
					KitSessionDeletionsEntity,
					{ session_id: t.sessionId, subject_id: t.member.member_id, stage, updated_at: new Date().toISOString() },
					["session_id"],
				),
			);
			const read = vi.spyOn(t.services.gateway, "getSession").mockResolvedValue({
				...t.snapshot(),
				usage: { ...usage, output_tokens: 90 },
			});
			const remove = vi.spyOn(t.services.gateway, "deleteSession");
			t.db.exec(`CREATE TRIGGER fail_deleting BEFORE UPDATE OF stage ON kit_session_deletions
				WHEN NEW.stage = 'deleting' BEGIN SELECT RAISE(ABORT, 'disk failed'); END`);
			const recovering = await t.restart();
			await expect(recovering.sessions.delete(t.sessionId)).rejects.toMatchObject({
				details: { stage: "delete", deletion_uncertain: true },
			});
			expect((await savedDeletion(recovering.db, t.sessionId))?.stage).toBe("uncertain");
			expect(await recovering.services.memberUsage.hasFinalSnapshot(t.sessionId)).toBe(true);
			expect((await recovering.services.memberUsage.summary(t.member.member_id)).metrics.output_tokens.value).toBe(90);
			expect(remove).not.toHaveBeenCalled();
			const restarted = await t.restart();
			expect(await restarted.services.sessionIndex.get(t.sessionId)).not.toBeNull();
			await expect(restarted.sessions.send(t.sessionId, { text: "new execution" })).rejects.toMatchObject({
				code: "conflict",
				message: "会话正在删除或删除结果待确认，请先重试删除",
			});
			await expect(
				restarted.sessions.respondToolApproval(t.sessionId, { batch_id: "b", call_id: "c", result: "allow" }),
			).rejects.toMatchObject({ code: "conflict", message: "会话正在删除或删除结果待确认，请先重试删除" });
			// 旧 DELETE 此时才完成；新进程依据封存值收尾，不能再向 Provider 发 DELETE。
			read.mockResolvedValue(null);
			await restarted.sessions.delete(t.sessionId);
			expect(await restarted.services.sessionIndex.get(t.sessionId)).toBeNull();
			expect((await savedDeletion(restarted.db, t.sessionId))?.stage).toBe("deleted");
			expect(await restarted.services.memberUsage.summary(t.member.member_id)).toMatchObject({
				deleted_session_count: 1,
				metrics: { output_tokens: { value: 90 } },
			});
			expect(remove).not.toHaveBeenCalled();
		},
	);

	it.each([
		{ scenario: "本次删除成功", missing: false },
		{ scenario: "此前已删除", missing: true },
	])("远端会话$scenario 后本地收尾失败，重启后保留写保护并补本地收尾", async ({ missing }) => {
		const t = await setup();
		let remoteDeleted = false;
		vi.spyOn(t.services.gateway, "getSession").mockImplementation(async () => (remoteDeleted ? null : t.snapshot()));
		const remove = vi.spyOn(t.services.gateway, "deleteSession").mockImplementation(async () => {
			remoteDeleted = true;
		});
		if (missing) {
			await t.services.memberUsage.refresh(t.member.member_id, true);
			remoteDeleted = true;
		}
		t.db.exec(`CREATE TRIGGER fail_finalize BEFORE DELETE ON kit_sessions
			BEGIN SELECT RAISE(ABORT, 'disk failed'); END`);
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({
			details: { stage: "finalize", deletion_uncertain: false },
		});
		expect(remove).toHaveBeenCalledTimes(missing ? 0 : 1);
		const restarted = await t.restart();
		expect(await restarted.services.sessionIndex.get(t.sessionId)).not.toBeNull();
		expect(await restarted.services.memberUsage.hasFinalSnapshot(t.sessionId)).toBe(!missing);
		expect((await restarted.services.memberUsage.summary(t.member.member_id)).deleted_session_count).toBe(0);
		await expect(restarted.sessions.send(t.sessionId, { text: "after restart" })).rejects.toMatchObject({
			code: "conflict",
			message: "会话正在删除或删除结果待确认，请先重试删除",
		});
		await expect(
			restarted.sessions.respondToolApproval(t.sessionId, { batch_id: "b", call_id: "c", result: "allow" }),
		).rejects.toMatchObject({ code: "conflict", message: "会话正在删除或删除结果待确认，请先重试删除" });
		t.db.exec("DROP TRIGGER fail_finalize");
		await restarted.sessions.delete(t.sessionId);
		expect(remove).toHaveBeenCalledTimes(missing ? 0 : 1);
		expect(await restarted.services.sessionIndex.get(t.sessionId)).toBeNull();
		expect((await savedDeletion(restarted.db, t.sessionId))?.stage).toBe("deleted");
		expect(await restarted.services.memberUsage.summary(t.member.member_id)).toMatchObject({
			deleted_session_count: 1,
			metrics: { input_tokens: { value: 120 }, output_tokens: { value: 80 } },
		});
	});

	it("删除超时结果不明时阻止发送，重启后可依据已保存快照确认远端删除并完成本地记录", async () => {
		const t = await setup();
		const read = vi.spyOn(t.services.gateway, "getSession").mockResolvedValue(t.snapshot());
		const late = deferred<void>();
		const remove = vi.spyOn(t.services.gateway, "deleteSession").mockReturnValue(late.promise);
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({ details: { deletion_uncertain: true } });
		expect((await savedDeletion(t.db, t.sessionId))?.stage).toBe("uncertain");
		await expect(t.sessions.send(t.sessionId, { text: "new" })).rejects.toMatchObject({ code: "conflict" });
		late.resolve();
		read.mockResolvedValue(null);
		const restarted = new SessionService(
			t.services.gateway,
			new SessionHistoryService(t.services.gateway),
			t.services.buffers,
			t.services.sessionIndex,
			t.config,
			t.services.metrics,
			t.services.memberUsage,
			t.services.usageLimits,
			createSqliteDatabase(t.db),
			new SessionRuntimeService(),
			t.services.sessionMessageSync,
		);
		await restarted.delete(t.sessionId);
		expect(remove).toHaveBeenCalledOnce();
		expect((await t.services.memberUsage.summary(t.member.member_id)).deleted_session_count).toBe(1);
	});

	it("中断超时后重试详情失败仍保留写保护，迟到中断不能误伤新执行", async () => {
		const t = await setup();
		const read = vi.spyOn(t.services.gateway, "getSession").mockResolvedValue(t.snapshot("running"));
		const late = deferred<undefined>();
		vi.spyOn(t.services.gateway, "interrupt").mockReturnValue(late.promise);
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({ retryable: true });
		expect((await savedDeletion(t.db, t.sessionId))?.stage).toBe("preparing");
		read.mockRejectedValue(new Error("unavailable"));
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({ retryable: true });
		await expect(t.sessions.send(t.sessionId, { text: "new execution" })).rejects.toMatchObject({ code: "conflict" });
		late.resolve(undefined);
		read.mockResolvedValue(t.snapshot());
		await t.sessions.delete(t.sessionId);
		expect(await t.services.sessionIndex.get(t.sessionId)).toBeNull();
	});

	it.each(["missing-usage", "write-failed"])(
		"中断超时后自然 idle 与 %s 不能解锁，重启后也阻止新执行直到显式删除完成",
		async (mode) => {
			const t = await setup();
			const read = vi.spyOn(t.services.gateway, "getSession").mockResolvedValue(t.snapshot("running"));
			const late = deferred<undefined>();
			const interrupt = vi.spyOn(t.services.gateway, "interrupt").mockReturnValue(late.promise);
			const send = vi.spyOn(t.services.gateway, "sendMessage");
			const remove = vi.spyOn(t.services.gateway, "deleteSession").mockResolvedValue();
			await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({ retryable: true });
			// 旧任务自然结束不代表 interrupt 已返回；本次无法封存用量，不能因此恢复发送。
			read.mockResolvedValue(mode === "missing-usage" ? { ...t.snapshot(), usage: undefined } : t.snapshot());
			if (mode === "write-failed")
				t.db.exec(`CREATE TRIGGER fail_snapshot BEFORE UPDATE OF finalized_at ON kit_session_usage
				BEGIN SELECT RAISE(ABORT, 'disk failed'); END`);
			await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({
				details: { stage: "capture", execution_stopped: true },
			});
			expect((await savedDeletion(t.db, t.sessionId))?.stage).toBe("preparing");
			await expect(t.sessions.send(t.sessionId, { text: "before late interrupt" })).rejects.toMatchObject({
				code: "conflict",
			});
			const restarted = await t.restart();
			await expect(restarted.sessions.delete(t.sessionId)).rejects.toMatchObject({ details: { stage: "capture" } });
			await expect(restarted.sessions.send(t.sessionId, { text: "after restart" })).rejects.toMatchObject({
				code: "conflict",
				message: "会话正在删除或删除结果待确认，请先重试删除",
			});
			await expect(
				restarted.sessions.respondToolApproval(t.sessionId, { batch_id: "b", call_id: "c", result: "allow" }),
			).rejects.toMatchObject({ code: "conflict", message: "会话正在删除或删除结果待确认，请先重试删除" });
			expect(await restarted.services.sessionIndex.get(t.sessionId)).not.toBeNull();
			expect(interrupt).toHaveBeenCalledOnce();
			expect(send).not.toHaveBeenCalled();
			expect(remove).not.toHaveBeenCalled();
			late.resolve(undefined);
			if (mode === "write-failed") t.db.exec("DROP TRIGGER fail_snapshot");
			read.mockResolvedValue(t.snapshot());
			await restarted.sessions.delete(t.sessionId);
			expect(remove).toHaveBeenCalledOnce();
			expect(await restarted.services.sessionIndex.get(t.sessionId)).toBeNull();
			expect((await restarted.services.memberUsage.summary(t.member.member_id)).metrics.output_tokens.value).toBe(80);
		},
	);

	it("等待在途发送完成后采集，同时拒绝新发送、审批和重复删除", async () => {
		const t = await setup();
		const sending = deferred<{ accepted: boolean; event_ids: string[] }>();
		const started = deferred<void>();
		vi.spyOn(t.services.gateway, "sendMessage").mockImplementation(() => {
			started.resolve();
			return sending.promise;
		});
		const read = vi.spyOn(t.services.gateway, "getSession").mockResolvedValue(t.snapshot());
		vi.spyOn(t.services.gateway, "deleteSession").mockResolvedValue();
		const first = t.sessions.send(t.sessionId, { text: "in-flight" });
		await started.promise;
		read.mockClear();
		const deleting = t.sessions.delete(t.sessionId);
		await expect(t.sessions.send(t.sessionId, { text: "late" })).rejects.toMatchObject({ code: "conflict" });
		await expect(
			t.sessions.respondToolApproval(t.sessionId, { batch_id: "b", call_id: "c", result: "allow" }),
		).rejects.toMatchObject({ code: "conflict" });
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({ code: "conflict" });
		expect(read).not.toHaveBeenCalled();
		sending.resolve({ accepted: true, event_ids: [] });
		await first;
		await deleting;
		expect((await t.services.memberUsage.summary(t.member.member_id)).session_count).toBe(1);
	});

	it.each([
		{ action: "delete", path: "", method: "DELETE", result: { deleted: true }, limit: null },
		{ action: "archive", path: "/archive", method: "POST", result: { archived: true }, limit: 1000 },
	] as const)("$action 清理缺失会话后恢复发送", async ({ action, path, method, result, limit }) => {
		const t = await setup();
		const other = await t.create();
		const limits = t.services.usageLimits;
		await limits.setPolicy(
			{ monthly_tokens: limit, monthly_active_seconds: null, daily_tokens: null, daily_active_seconds: null },
			"admin:test",
		);
		await expect(
			limits.runSend(t.sessionId, { text: "旧请求", clientMessageId: "old" }, undefined, async () => {
				throw new TypeError("模拟 Provider 响应丢失");
			}),
		).rejects.toMatchObject({ code: "conflict", retryable: false });
		const get = t.services.gateway.getSession.bind(t.services.gateway);
		const capture = vi
			.spyOn(t.services.gateway, "getSession")
			.mockImplementation(async (sessionId) => (sessionId === t.sessionId ? t.snapshot() : get(sessionId)));
		await t.services.memberUsage.refresh(t.member.member_id, true);
		const before = await limits.member(t.member.member_id);
		expect(before.tokens).toMatchObject({ used: 200, status: "ok" });
		const usageRow = t.db.prepare("SELECT * FROM kit_session_usage WHERE session_id = ?");
		const saved = usageRow.get(t.sessionId);
		expect(saved).toMatchObject({ ...usage, ...stats, captured_at: expect.any(String), finalized_at: null });
		capture.mockRestore();
		await t.services.gateway.deleteSession(t.sessionId);
		const read = vi.spyOn(t.services.gateway, "getSession");
		const app = createApp(t.services);
		const login = await app.request("/api/kit/auth/login", {
			method: "POST",
			headers: { ...loginHeaders, "content-type": "application/json" },
			body: JSON.stringify({ username: "owner", password: "Usage!Delete2026" }),
		});
		const headers = { "content-type": "application/json", ...testHeaders((await readLogin(login)).credential) };
		const interrupt = vi.spyOn(t.services.gateway, "interrupt");
		const remove = vi.spyOn(t.services.gateway, "deleteSession");
		const archive = vi.spyOn(t.services.gateway, "archiveSession");
		const execute = (sessionId: string, confirmation: { plan_id: string; confirm_token: string }) =>
			app.request(`/api/kit/sessions/${sessionId}${path}`, { method, headers, body: JSON.stringify(confirmation) });
		expect((await execute(t.sessionId, { plan_id: "p", confirm_token: "forged" })).status).toBe(428);
		const plan = await app.request(`/api/kit/sessions/${t.sessionId}/plan`, {
			method: "POST",
			headers,
			body: JSON.stringify({ action }),
		});
		const { data } = (await plan.json()) as { data: { plan_id: string; confirm_token: string } };
		expect((await execute(other.session_id, data)).status).toBe(428);
		expect(read).not.toHaveBeenCalled();
		expect(archive).not.toHaveBeenCalled();
		expect(await t.services.sessionIndex.get(t.sessionId)).not.toBeNull();
		expect(await t.services.sessionIndex.get(other.session_id)).not.toBeNull();
		const confirmed = await execute(t.sessionId, data);
		expect(confirmed.status).toBe(200);
		expect(await confirmed.json()).toEqual({ data: result });
		expect(await t.services.sessionIndex.get(t.sessionId)).toBeNull();
		expect(interrupt).not.toHaveBeenCalled();
		expect(remove).not.toHaveBeenCalled();
		const response = await app.request("/api/kit/sessions", { headers });
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ data: [{ session_id: other.session_id }] });
		expect(usageRow.get(t.sessionId)).toEqual({
			...saved,
			status: "deleted",
			deleted_at: expect.any(String),
		});
		expect((await t.services.memberUsage.summary(t.member.member_id)).deleted_session_count).toBe(1);

		read.mockClear();
		const send = vi.spyOn(t.services.gateway, "sendMessage").mockResolvedValue({ event_ids: ["next-event"] });
		await expect(
			t.services.sessions.send(other.session_id, { text: "新请求", clientMessageId: "next" }),
		).resolves.toEqual({ event_ids: ["next-event"] });
		expect(send).toHaveBeenCalledOnce();
		expect((await limits.member(t.member.member_id)).tokens).toEqual(before.tokens);
		expect(read).not.toHaveBeenCalledWith(t.sessionId);
		const oldRequest = t.db
			.prepare("SELECT status FROM kit_usage_limit_requests WHERE session_id = ?")
			.get(t.sessionId);
		expect(oldRequest).toEqual({ status: "settled" });
	});

	it.each([true, false])("补同步耗尽重试时保留会话，重新确认后才删除（成员 %s）", async (member) => {
		const messages = createMemorySessionMessageStore();
		const t = await setup(messages);
		if (!member) vi.spyOn(t.services.memberUsage, "isMemberSession").mockResolvedValue(false);
		await t.services.gateway.sendMessage(t.sessionId, { text: "待保存的正文" });
		await vi.waitFor(async () => expect((await t.services.gateway.getSession(t.sessionId))?.status).toBe("idle"));
		vi.spyOn(t.services.gateway, "getSession").mockResolvedValue(t.snapshot());
		const list = vi.spyOn(t.services.gateway, "listMessagePage").mockRejectedValue(new Error("private provider error"));
		const remove = vi.spyOn(t.services.gateway, "deleteSession");
		const seal = vi.spyOn(messages, "deleteSession");
		await expect(t.services.sessions.delete(t.sessionId)).rejects.toMatchObject({
			code: "conflict",
			message: "会话消息同步失败，远端会话未删除，请重试",
			retryable: true,
			...(member && { details: { stage: "delete", deletion_uncertain: false } }),
		});
		expect(list).toHaveBeenCalledTimes(3);
		expect(remove).not.toHaveBeenCalled();
		expect(seal).not.toHaveBeenCalled();
		expect(await t.services.sessionIndex.get(t.sessionId)).not.toBeNull();
		expect(await savedDeletion(t.db, t.sessionId)).toBeNull();
		list.mockRestore();
		await t.services.sessions.delete(t.sessionId);
		expect(remove).toHaveBeenCalledOnce();
		expect(seal).toHaveBeenCalledOnce();
		expect(await t.services.sessionIndex.get(t.sessionId)).toBeNull();
	});

	it("首次 DELETE 结果不明，重新确认时用尽时限，重启后仍保留结果不明的状态", async () => {
		const t = await setup();
		const read = vi.spyOn(t.services.gateway, "getSession").mockResolvedValue(t.snapshot());
		const remove = vi.spyOn(t.services.gateway, "deleteSession").mockRejectedValue(new TypeError("connection reset"));
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({ details: { deletion_uncertain: true } });
		// 在落库 deleting 的过程中耗尽预算，覆盖发出 DELETE 前的最后一次超时检查。
		const clock = vi.spyOn(Date, "now");
		t.db.function("expire_request", () => {
			clock.mockReturnValue(Date.now() + 200);
			return null;
		});
		t.db.exec(`CREATE TEMP TRIGGER expire_deleting AFTER UPDATE OF stage ON kit_session_deletions
			WHEN NEW.stage = 'deleting' BEGIN SELECT expire_request(); END`);
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({ details: { deletion_uncertain: true } });
		clock.mockRestore();
		expect(remove).toHaveBeenCalledOnce();
		expect((await savedDeletion(t.db, t.sessionId))?.stage).toBe("uncertain");
		const restarted = await t.restart();
		read.mockRejectedValueOnce(new Error("unavailable"));
		await expect(restarted.sessions.delete(t.sessionId)).rejects.toMatchObject({
			details: { deletion_uncertain: true },
		});
		expect(await restarted.services.memberUsage.hasFinalSnapshot(t.sessionId)).toBe(true);
		read.mockResolvedValue(null);
		await restarted.sessions.delete(t.sessionId);
		expect(remove).toHaveBeenCalledOnce();
		expect(await restarted.services.sessionIndex.get(t.sessionId)).toBeNull();
	});

	it("补同步超过删除时限后不再发出远端 DELETE", async () => {
		const t = await setup();
		vi.spyOn(t.services.gateway, "getSession").mockResolvedValue(t.snapshot());
		const remove = vi.spyOn(t.services.gateway, "deleteSession").mockResolvedValue();
		vi.spyOn(t.services.sessionMessageSync, "flush").mockImplementation(
			() => new Promise((resolve) => setTimeout(resolve, 200)),
		);
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({ code: "conflict", retryable: true });
		expect(remove).not.toHaveBeenCalled();
		expect(await t.services.sessionIndex.get(t.sessionId)).not.toBeNull();
	});

	it("非成员会话 DELETE 超时后跨重启阻止发送，迟到删除完成后只清理本地", async () => {
		const t = await setup();
		const { session_id: id } = await t.sessions.create({
			subjectId: "legacy-user",
			agentSlug: "assistant",
			remoteAgentId: "mock",
		});
		const late = deferred<void>();
		const original = t.services.gateway.deleteSession.bind(t.services.gateway);
		const remove = vi.spyOn(t.services.gateway, "deleteSession").mockReturnValueOnce(late.promise);
		await expect(t.sessions.delete(id)).rejects.toMatchObject({
			code: "conflict",
			message: "删除结果尚未确认，请重试",
			retryable: true,
			details: { deletion_uncertain: true },
		});
		expect((await savedDeletion(t.db, id))?.stage).toBe("uncertain");
		expect(await t.services.sessionIndex.get(id)).not.toBeNull();
		await expect(t.sessions.send(id, { text: "删除中" })).rejects.toMatchObject({ code: "conflict" });
		const restarted = await t.restart();
		await expect(restarted.sessions.send(id, { text: "重启后" })).rejects.toMatchObject({ code: "conflict" });
		await original(id);
		late.resolve();
		await restarted.sessions.delete(id);
		expect(remove).toHaveBeenCalledOnce();
		expect(await savedDeletion(restarted.db, id)).toBeNull();
		expect(await restarted.services.sessionIndex.get(id)).toBeNull();
	});

	it("非成员会话丢失删除响应后先核实详情，重试不重复回写，清理阶段失败时回滚索引", async () => {
		const t = await setup(createMemorySessionMessageStore());
		const { session_id: id } = await t.sessions.create({
			subjectId: "legacy-user",
			agentSlug: "assistant",
			remoteAgentId: "mock",
		});
		const flush = vi.spyOn(t.services.sessionMessageSync, "flush");
		const remove = vi.spyOn(t.services.gateway, "deleteSession").mockRejectedValueOnce(new TypeError("reset"));
		await expect(t.services.sessions.delete(id)).rejects.toMatchObject({ details: { deletion_uncertain: true } });
		vi.spyOn(t.services.gateway, "getSession").mockRejectedValueOnce(new Error("unavailable"));
		await expect(t.services.sessions.delete(id)).rejects.toMatchObject({ details: { deletion_uncertain: true } });
		expect(remove).toHaveBeenCalledOnce();
		t.db.exec(`CREATE TRIGGER fail_cleanup BEFORE DELETE ON kit_session_deletions
			BEGIN SELECT RAISE(ABORT, 'disk failed'); END`);
		await expect(t.services.sessions.delete(id)).rejects.toMatchObject({ details: { stage: "finalize" } });
		expect(remove).toHaveBeenCalledTimes(2);
		expect(await t.services.sessionIndex.get(id)).not.toBeNull();
		expect((await savedDeletion(t.db, id))?.stage).toBe("deleting");
		t.db.exec("DROP TRIGGER fail_cleanup");
		await t.services.sessions.delete(id);
		expect(flush).toHaveBeenCalledOnce();
		expect(remove).toHaveBeenCalledTimes(2);
		expect(await savedDeletion(t.db, id)).toBeNull();
		expect(await t.services.sessionIndex.get(id)).toBeNull();
	});

	it("非成员会话远端已经删除时只补本地清理", async () => {
		const messages = createMemorySessionMessageStore();
		const t = await setup(messages);
		vi.spyOn(t.services.memberUsage, "isMemberSession").mockResolvedValue(false);
		await t.services.gateway.deleteSession(t.sessionId);
		const remove = vi.spyOn(t.services.gateway, "deleteSession");
		const seal = vi.spyOn(messages, "deleteSession");
		await t.sessions.delete(t.sessionId);
		expect(remove).not.toHaveBeenCalled();
		expect(seal).toHaveBeenCalledOnce();
		expect(await t.services.sessionIndex.get(t.sessionId)).toBeNull();
	});

	it("非成员会话补同步超时后保留本地索引", async () => {
		const t = await setup();
		vi.spyOn(t.services.memberUsage, "isMemberSession").mockResolvedValue(false);
		const remove = vi.spyOn(t.services.gateway, "deleteSession").mockResolvedValue();
		vi.spyOn(t.services.sessionMessageSync, "flush").mockImplementation(
			() => new Promise((resolve) => setTimeout(resolve, 200)),
		);
		await expect(t.sessions.delete(t.sessionId)).rejects.toMatchObject({
			code: "conflict",
			message: "删除超时，远端会话未删除，请重试",
			retryable: true,
		});
		expect(remove).not.toHaveBeenCalled();
		expect(await t.services.sessionIndex.get(t.sessionId)).not.toBeNull();
	});
});
