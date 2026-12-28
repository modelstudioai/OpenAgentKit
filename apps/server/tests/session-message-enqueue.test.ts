import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../src/store/db.ts";
import { createMemorySessionMessageStore } from "../src/store/session-messages.ts";
import { testConfig } from "./helpers/config.ts";
import { createKitServices } from "./helpers/services.ts";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	vi.restoreAllMocks();
	for (const close of cleanup.splice(0).reverse()) await close();
});

async function harness(env: Record<string, string> = {}) {
	const dataDir = mkdtempSync(join(tmpdir(), "kit-sse-enqueue-"));
	const db = await openDatabase(dataDir);
	const services = createKitServices(
		testConfig({
			KIT_GATEWAY: "mock",
			KIT_DATA_DIR: dataDir,
			KIT_MONGODB_URL: "off",
			...env,
		}),
		db,
		{ messages: createMemorySessionMessageStore() },
	);
	cleanup.push(async () => {
		await services.close();
		rmSync(dataDir, { recursive: true, force: true });
	});
	return { services, db };
}

function jobs(db: Awaited<ReturnType<typeof openDatabase>>) {
	return db.prepare("SELECT webhook_id, trigger_type, status FROM kit_session_message_jobs").all() as Array<{
		webhook_id: string;
		trigger_type: string;
		status: string;
	}>;
}

async function session(services: Awaited<ReturnType<typeof harness>>["services"]) {
	const created = await services.sessions.create({
		subjectId: "member_enqueue",
		agentSlug: "assistant",
		remoteAgentId: "agent_mock_assistant",
	});
	return created.session_id;
}

describe("方案 A · 实时流入队", () => {
	it("idle 与 failed 在封存后入队，键带上当时的 last_event_at", async () => {
		const { services, db } = await harness();
		const sessionId = await session(services);
		await services.sessions.send(sessionId, { text: "你好" });
		await vi.waitFor(() => expect(jobs(db)).toHaveLength(1));
		const replica = await services.sessionIndex.replica(sessionId);
		const allowed = [replica?.lastEventAt, replica?.idleEpoch]
			.filter((value): value is string => Boolean(value))
			.map((value) => `sse_${sessionId}_${value}`);
		expect(jobs(db)[0]).toMatchObject({ status: "queued", trigger_type: "sse.idle" });
		expect(allowed).toContain(jobs(db)[0]?.webhook_id);

		await services.sessions.send(sessionId, { text: "这次请失败" });
		await vi.waitFor(() => expect(jobs(db).map((row) => row.trigger_type)).toContain("sse.failed"));
	});

	it.each([false, true])("同一会话自动执行排队轮仍会二次入队（保持订阅 %s）", async (subscribed) => {
		const { services, db } = await harness();
		const sessionId = await session(services);
		const stream = subscribed ? services.sessions.openStream(sessionId) : undefined;
		if (stream) await stream.next();
		try {
			await services.sessions.send(sessionId, { text: "第一段" });
			const queued = await services.sessions.send(sessionId, { text: "接着完成下一项", delivery: "next_turn" });
			const { sync, messages } = services.sessionMessageSync;
			await vi.waitFor(() => expect(jobs(db).length).toBeGreaterThan(0));
			expect(await sync.runOnce()).toBe(true);
			await vi.waitFor(() => expect(jobs(db)).toHaveLength(2), { timeout: 3000 });
			await sync.runOnce();
			const provider = await services.gateway.listMessagePage(sessionId);
			const replica = await messages.page(sessionId, 100);
			expect(replica.map((item) => item.event_id)).toEqual(provider.messages.map((item) => item.id));
			const accepted = jobs(db);
			expect(new Set(accepted.map((j) => j.webhook_id)).size).toBe(2);
			expect(accepted.some((j) => j.webhook_id.endsWith(queued.event_ids[0]!))).toBe(true);
			expect((await services.sessionIndex.get(sessionId))?.status).toBe("idle");
		} finally {
			await stream?.return(undefined);
		}
	});
	it("重连后只从 Inbox 恢复等待项，用户离页后仍同步自动执行轮的完整副本", async () => {
		const { services, db } = await harness();
		const { catalog, kitSessions, sessions, gateway, sessionMessageSync } = services;
		await catalog.upsert({ slug: "assistant", display_name: "Assistant", remote_agent_id: "agent_mock_assistant" });
		await catalog.setStatus("assistant", "listed");
		const { session_id: id } = await kitSessions.create("owner", { agent_slug: "assistant" });
		await kitSessions.send("owner", id, { text: "第一项" });
		const { event_ids } = await kitSessions.send("owner", id, { text: "第二项", delivery: "next_turn" });
		await sessions.closeStreams();
		const stream = sessions.openStream(id);
		await stream.next();
		const waiting = await kitSessions.inbox("owner", id);
		expect(waiting.items[0]?.event_id).toBe(event_ids[0]);
		expect((await gateway.listEvents(id)).events.some((e) => e.event_id === event_ids[0])).toBe(false);
		await stream.return(undefined);
		await vi.waitFor(() => expect(jobs(db).length).toBeGreaterThan(0));
		await sessionMessageSync.sync.runOnce();
		await vi.waitFor(() => expect(jobs(db)).toHaveLength(2), { timeout: 3000 });
		await sessionMessageSync.sync.runOnce();
		expect(jobs(db).some((job) => job.webhook_id.endsWith(event_ids[0]!))).toBe(true);
		const replica = await sessionMessageSync.messages.page(id, 100);
		const provider = await gateway.listMessagePage(id);
		expect(replica.map((item) => item.event_id)).toEqual(provider.messages.map((item) => item.id));
	});

	it("排队轮已出队再重连，空 Inbox 也不能让本轮终态被上一轮去重", async () => {
		const { services, db } = await harness();
		const { catalog, kitSessions, sessions, gateway, sessionMessageSync } = services;
		await catalog.upsert({ slug: "assistant", display_name: "Assistant", remote_agent_id: "agent_mock_assistant" });
		await catalog.setStatus("assistant", "listed");
		const { session_id: id } = await kitSessions.create("owner", { agent_slug: "assistant" });
		await kitSessions.send("owner", id, { text: "第一项" });
		const b = await kitSessions.send("owner", id, { text: "第二项", delivery: "next_turn" });
		await vi.waitFor(() => expect(jobs(db)).toHaveLength(1));
		expect(services.buffers.get(id)?.positions.has(b.event_ids[0]!)).toBe(true);
		await sessionMessageSync.sync.runOnce();
		await sessions.closeStreams();
		const stream = sessions.openStream(id);
		try {
			await stream.next();
			expect((await kitSessions.inbox("owner", id)).items).toEqual([]);
			expect((await gateway.getSession(id))?.status).toBe("running");
			await vi.waitFor(() => expect(jobs(db)).toHaveLength(2), { timeout: 3000 });
			await sessionMessageSync.sync.runOnce();
			// 直接读副本，避免请求历史第一页时触发补同步并掩盖漏掉的终态。
			const copy = await sessionMessageSync.messages.page(id, 100);
			const provider = await gateway.listMessagePage(id);
			expect(copy.map((item) => item.event_id)).toEqual(provider.messages.map((item) => item.id));
		} finally {
			await stream.return(undefined);
		}
	});

	it("requires_action、水合和 not_found 不入队", async () => {
		const { services, db } = await harness();
		const pending = await session(services);
		await services.sessions.send(pending, { text: "需要审批的操作" });
		await vi.waitFor(async () => expect((await services.sessionIndex.get(pending))?.status).toBe("requires_action"));

		const hydrated = await session(services);
		await services.gateway.sendMessage(hydrated, { text: "你好" });
		await vi.waitFor(async () => expect((await services.gateway.getSession(hydrated))?.status).toBe("idle"));
		await services.sessions.toolApprovals(hydrated);

		const frames = [];
		for await (const frame of services.sessions.openStream("missing-session")) frames.push(frame);
		expect(frames[0]).toMatchObject({ type: "error", data: { code: "not_found" } });
		expect(jobs(db)).toEqual([]);
	});

	it("入队失败时发送仍然返回", async () => {
		const { services } = await harness();
		const sessionId = await session(services);
		const accept = vi.spyOn(services.sessionMessageSync.sync, "accept").mockRejectedValue(new Error("queue down"));
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		await expect(services.sessions.send(sessionId, { text: "你好" })).resolves.toMatchObject({
			event_ids: [expect.any(String)],
		});
		await vi.waitFor(() => expect(accept).toHaveBeenCalled());
		await vi.waitFor(() => expect(logged).toHaveBeenCalledWith("[kit-server] 会话消息入队失败", expect.any(Error)));
	});

	it("审批挂起不入队，挂起结束后的 idle 仍入队", async () => {
		const { services, db } = await harness();
		const sessionId = await session(services);
		await services.sessions.send(sessionId, { text: "需要审批的操作" });
		await vi.waitFor(async () => expect((await services.sessionIndex.get(sessionId))?.status).toBe("requires_action"));
		expect(jobs(db)).toEqual([]);
		const pending = await services.sessions.toolApprovals(sessionId);
		expect(pending.requires_action).toBe(true);
		for (const callId of pending.pending_call_ids) {
			await services.sessions.respondToolApproval(sessionId, {
				batch_id: pending.batch_id ?? "",
				call_id: callId,
				result: "allow",
			});
		}
		await vi.waitFor(() => expect(jobs(db).map((row) => row.trigger_type)).toContain("sse.idle"));
	});

	it("webhook 模式不从实时流入队", async () => {
		const { services, db } = await harness({
			KIT_SESSION_MESSAGE_SYNC_MODE: "webhook",
			KIT_WEBHOOK_PUBLIC_URL: "https://kit.example.com",
			KIT_WEBHOOK_SIGNING_SECRET: "whsec_dGVzdA==",
		});
		const sessionId = await session(services);
		await services.sessions.send(sessionId, { text: "你好" });
		await vi.waitFor(async () => expect((await services.sessionIndex.get(sessionId))?.status).toBe("idle"));
		expect(jobs(db)).toEqual([]);
	});
});
