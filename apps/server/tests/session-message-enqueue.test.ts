import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createKitServices } from "../src/services/index.ts";
import { createSessionService } from "../src/services/sessions.ts";
import { openDatabase } from "../src/store/db.ts";
import { createMemorySessionMessageStore } from "../src/store/session-messages.ts";
import { testConfig } from "./helpers/config.ts";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	vi.restoreAllMocks();
	for (const close of cleanup.splice(0).reverse()) await close();
});

function harness(env: Record<string, string> = {}) {
	const dataDir = mkdtempSync(join(tmpdir(), "kit-sse-enqueue-"));
	const db = openDatabase(dataDir);
	const services = createKitServices(
		testConfig({
			KIT_GATEWAY: "mock",
			KIT_DATA_DIR: dataDir,
			ADMIN_TOKEN: "enqueue-admin",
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

function jobs(db: ReturnType<typeof openDatabase>) {
	return db.prepare("SELECT webhook_id, trigger_type, status FROM kit_session_message_jobs").all() as Array<{
		webhook_id: string;
		trigger_type: string;
		status: string;
	}>;
}

async function session(services: ReturnType<typeof harness>["services"]) {
	const created = await services.sessions.create({
		subjectId: "member_enqueue",
		agentSlug: "assistant",
		remoteAgentId: "agent_mock_assistant",
	});
	return created.session_id;
}

describe("方案 A · 实时流入队", () => {
	it("idle 与 failed 在封存后入队，键带上当时的 last_event_at", async () => {
		const { services, db } = harness();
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

	it("requires_action、水合和 not_found 不入队", async () => {
		const { services, db } = harness();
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
		const { services } = harness();
		const sessionId = await session(services);
		const enqueueStream = vi.fn(async () => {
			throw new Error("queue down");
		});
		const sessions = createSessionService({
			gateway: services.gateway,
			buffers: services.buffers,
			sessionIndex: services.sessionIndex,
			enqueueStream,
		});
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		await expect(sessions.send(sessionId, { text: "你好" })).resolves.toMatchObject({
			event_ids: [expect.any(String)],
		});
		await vi.waitFor(() => expect(enqueueStream).toHaveBeenCalled());
		await vi.waitFor(() => expect(logged).toHaveBeenCalledWith("[kit-server] 会话消息入队失败", expect.any(Error)));
	});

	it("webhook 模式不从实时流入队", async () => {
		const { services, db } = harness({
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
