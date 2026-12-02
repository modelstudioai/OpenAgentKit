import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KitError, type SessionEvent } from "@openagentkit/sdk/protocol";
import type { ProviderSessionEvent } from "@openagentpack/sdk";
import { afterEach, describe, expect, it } from "vitest";
import type { ListedSessionMessage } from "../gateway/session-messages.ts";
import { openDatabase } from "../store/db.ts";
import { createSessionMessageJobStore } from "../store/session-message-jobs.ts";
import { createSessionMessageStore } from "../store/session-messages.ts";
import { createSessionIndex } from "../store/sessions.ts";
import { createSqliteDatabase } from "../store/sqlite.ts";
import { createSessionHistory } from "./session-history.ts";
import { createSessionMessageSync } from "./session-message-sync.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});

const at = "2026-11-20T00:00:00.000Z";

function source(id: string, text: string): ProviderSessionEvent {
	const event: SessionEvent = {
		event_id: id,
		type: "message",
		role: "user",
		created_at: at,
		content: [{ type: "text", text }],
	};
	return { type: "message", raw_type: "message", id, role: "user", raw: { id }, snapshot: event };
}

function message(id: string, text: string): ListedSessionMessage {
	return {
		id,
		object: "message",
		status: "completed",
		role: "user",
		type: "message",
		created_at: at,
		content: [{ type: "text", text }],
		metadata: null,
		is_error: null,
		source: source(id, text),
	};
}

function database() {
	const dir = mkdtempSync(join(tmpdir(), "kit-history-"));
	const sqlite = openDatabase(dir);
	cleanup.push(() => {
		sqlite.close();
		rmSync(dir, { recursive: true, force: true });
	});
	const db = createSqliteDatabase(sqlite);
	const sessionIndex = createSessionIndex(db);
	const jobs = createSessionMessageJobStore(db);
	const messages = createSessionMessageStore(db);
	return { db, sessionIndex, jobs, messages };
}

async function seed(
	db: ReturnType<typeof createSqliteDatabase>,
	input: { status?: string; idle?: string | null; synced?: string | null } = {},
) {
	await db.run(
		`INSERT INTO kit_sessions
		(session_id, subject_id, purpose, agent_slug, status, created_at, last_event_at, idle_epoch, messages_synced_epoch)
		VALUES ('sess_1', 'member_1', 'experience', 'assistant', ?, ?, ?, ?, ?)`,
		input.status ?? "idle",
		at,
		at,
		input.idle === undefined ? at : input.idle,
		input.synced === undefined ? at : input.synced,
	);
}

function historyOf(
	stores: ReturnType<typeof database>,
	mode: "db" | "fallback",
	gateway: {
		listMessagePage: () => Promise<{ messages: ListedSessionMessage[]; next_page_token: string | null }>;
		listEvents?: () => Promise<{ events: SessionEvent[]; next_page_token: string | null }>;
	},
) {
	let listed = 0;
	let cloud = 0;
	const sync = createSessionMessageSync({
		jobs: stores.jobs,
		messages: stores.messages,
		gateway: {
			async listMessagePage() {
				listed += 1;
				return gateway.listMessagePage();
			},
		},
		epochs: {
			snapshot: (sessionId) => stores.sessionIndex.replica(sessionId),
			publish: (sessionId, epoch, eventId) => stores.sessionIndex.publishMessageEpoch(sessionId, epoch, eventId),
		},
	});
	const history = createSessionHistory({
		mode,
		attempts: 2,
		jobs: stores.jobs,
		messages: stores.messages,
		gateway: {
			async listEvents() {
				cloud += 1;
				return gateway.listEvents?.() ?? { events: [], next_page_token: null };
			},
		},
		sync,
		replica: (sessionId) => stores.sessionIndex.replica(sessionId),
	});
	return { history, calls: () => ({ listed, cloud }) };
}

describe("会话历史读取", () => {
	it("代号对齐时直接读本地，不再问云上", async () => {
		const stores = database();
		await seed(stores.db);
		const event = source("evt_1", "你好");
		await stores.db.run(
			`INSERT INTO kit_session_messages
			(session_id, event_id, ordinal, object, status, role, type, created_at, content_json, raw_json, subject_id, purpose, stored_bytes, last_job_id, synced_at)
			VALUES ('sess_1', 'evt_1', 0, 'message', 'completed', 'user', 'message', ?, '[]', ?, 'member_1', 'experience', 2, 'job', ?)`,
			at,
			JSON.stringify(event),
			at,
		);
		const { history, calls } = historyOf(stores, "db", {
			listMessagePage: () => Promise.reject(new Error("不应拉取")),
		});
		const page = await history.events("sess_1", { limit: 10 });
		expect(page.events.map((item) => item.event_id)).toEqual(["evt_1"]);
		expect(page.next_page_token).toBeNull();
		expect(calls()).toEqual({ listed: 0, cloud: 0 });
	});

	it("空闲且代号未写下时补同步，并在结束后写下代号", async () => {
		const stores = database();
		await seed(stores.db, { synced: null });
		const { history, calls } = historyOf(stores, "db", {
			listMessagePage: () => Promise.resolve({ messages: [message("evt_2", "回复")], next_page_token: null }),
		});
		const page = await history.events("sess_1");
		expect(page.events.map((item) => item.event_id)).toEqual(["evt_2"]);
		expect(calls().listed).toBe(1);
		expect(calls().cloud).toBe(0);
		expect((await stores.sessionIndex.replica("sess_1"))?.messagesSyncedEpoch).toBe(at);
		const again = historyOf(stores, "db", { listMessagePage: () => Promise.reject(new Error("不应再拉")) });
		await again.history.events("sess_1");
		expect(again.calls().listed).toBe(0);
	});

	it("回合进行中可以返回刚写入的页，但不写代号", async () => {
		const stores = database();
		await seed(stores.db, { status: "running", synced: null });
		const { history } = historyOf(stores, "db", {
			listMessagePage: () => Promise.resolve({ messages: [message("evt_3", "半截")], next_page_token: null }),
		});
		const page = await history.events("sess_1");
		expect(page.events.map((item) => item.event_id)).toEqual(["evt_3"]);
		expect((await stores.sessionIndex.replica("sess_1"))?.messagesSyncedEpoch).toBeNull();
	});

	it("本地页按创建时间和事件编号翻页，云上游标在 db 模式无效", async () => {
		const stores = database();
		await seed(stores.db);
		for (const [ordinal, eventId] of ["evt_c", "evt_a", "evt_b"].entries()) {
			await stores.db.run(
				`INSERT INTO kit_session_messages
				(session_id, event_id, ordinal, object, status, role, type, created_at, content_json, subject_id, purpose, stored_bytes, last_job_id, synced_at)
				VALUES ('sess_1', ?, ?, 'message', 'completed', 'user', 'message', ?, '[]', 'member_1', 'experience', 2, 'job', ?)`,
				eventId,
				ordinal,
				at,
				at,
			);
		}
		const { history, calls } = historyOf(stores, "db", {
			listMessagePage: () => Promise.reject(new Error("不应拉取")),
		});
		const first = await history.events("sess_1", { limit: 2 });
		expect(first.events.map((item) => item.event_id)).toEqual(["evt_c", "evt_a"]);
		expect(first.next_page_token).toMatch(/^kitm1\./);
		const second = await history.events("sess_1", { pageToken: first.next_page_token ?? "", limit: 2 });
		expect(second.events.map((item) => item.event_id)).toEqual(["evt_b"]);
		expect(second.next_page_token).toBeNull();
		await expect(history.events("sess_1", { pageToken: "page-2" })).rejects.toMatchObject({
			code: "invalid_request",
		});
		expect(calls()).toEqual({ listed: 0, cloud: 0 });
	});

	it("请求取消时停止补同步，fallback 也不再问云上", async () => {
		const stores = database();
		await seed(stores.db, { synced: null });
		const controller = new AbortController();
		const { history, calls } = historyOf(stores, "fallback", {
			listMessagePage: () => {
				controller.abort();
				return Promise.reject(new DOMException("已取消", "AbortError"));
			},
			listEvents: () => Promise.resolve({ events: [], next_page_token: null }),
		});
		await expect(history.events("sess_1", { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
		expect(calls().cloud).toBe(0);
		expect(await stores.jobs.inflight("sess_1")).toBe("queued");
	});

	it("db 模式同步失败返回错误，fallback 改走云上", async () => {
		const stores = database();
		await seed(stores.db, { synced: null });
		const failing = historyOf(stores, "db", {
			listMessagePage: () => Promise.reject(new KitError("provider_error", "上游失败", { retryable: true })),
		});
		await expect(failing.history.events("sess_1")).rejects.toMatchObject({ code: "provider_error", retryable: true });
		expect(failing.calls().cloud).toBe(0);

		const cloudEvent: SessionEvent = { event_id: "evt_cloud", type: "message", created_at: at, content: [] };
		const fallback = historyOf(stores, "fallback", {
			listMessagePage: () => Promise.reject(new KitError("provider_error", "上游失败", { retryable: true })),
			listEvents: () => Promise.resolve({ events: [cloudEvent], next_page_token: "page-2" }),
		});
		const page = await fallback.history.events("sess_1");
		expect(page.events).toEqual([cloudEvent]);
		expect(page.next_page_token).toBe("page-2");
		const next = await fallback.history.events("sess_1", { pageToken: "page-2" });
		expect(next.events).toEqual([cloudEvent]);
		expect(fallback.calls().cloud).toBe(2);
	});

	it("按列出顺序还原状态帧，等待批准的稳定会话写代号", async () => {
		const stores = database();
		await seed(stores.db, { status: "requires_action", synced: null });
		const status: SessionEvent = {
			event_id: "evt_z_status",
			type: "session_status",
			created_at: at,
			content: [{ type: "data", data: { session_status: "idle", stop_reason: { type: "requires_action" } } }],
		};
		const reply = message("evt_a_reply", "需要批准");
		const statusMessage: ListedSessionMessage = {
			id: "evt_z_status",
			object: "event",
			status: "completed",
			role: "",
			type: "session_status",
			created_at: at,
			content: status.content,
			metadata: null,
			is_error: null,
			source: {
				type: "status",
				raw_type: "session_status",
				id: "evt_z_status",
				raw: { id: "evt_z_status" },
				snapshot: status,
			},
		};
		const { history, calls } = historyOf(stores, "db", {
			listMessagePage: () => Promise.resolve({ messages: [statusMessage, reply], next_page_token: null }),
		});
		const page = await history.events("sess_1");
		expect(page.events.map((item) => item.event_id)).toEqual(["evt_z_status", "evt_a_reply"]);
		expect(page.events[0]?.type).toBe("session_status");
		expect((await stores.sessionIndex.replica("sess_1"))?.messagesSyncedEpoch).toBe(at);
		const again = historyOf(stores, "db", { listMessagePage: () => Promise.reject(new Error("不应再拉")) });
		const rest = await again.history.events("sess_1", { afterId: "evt_z_status" });
		expect(rest.events.map((item) => item.event_id)).toEqual(["evt_a_reply"]);
		expect(again.calls().listed).toBe(0);
		expect(calls().listed).toBe(1);
	});
});
