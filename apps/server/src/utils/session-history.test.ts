import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KitError, type SessionEvent } from "@openagentkit/sdk/protocol";
import type { ProviderSessionEvent } from "@openagentpack/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { type ListedSessionMessage, listedMessageSettled } from "../gateway/session-messages.ts";
import { openDatabase } from "../store/db.ts";
import { createSessionMessageJobStore } from "../store/session-message-jobs.ts";
import {
	createMemorySessionMessageStore,
	createUnavailableSessionMessageStore,
	type SessionMessageRow,
} from "../store/session-messages.ts";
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
	const messages = createMemorySessionMessageStore();
	return { db, sessionIndex, jobs, messages };
}

function stored(eventId: string, raw: string | null = null): SessionMessageRow {
	return {
		sessionId: "sess_1",
		eventId,
		ordinal: 0,
		object: "message",
		status: "completed",
		role: "user",
		type: "message",
		createdAt: at,
		isError: null,
		contentJson: "[]",
		metadataJson: null,
		rawJson: raw,
		subjectId: "member_1",
		purpose: "experience",
		storedBytes: 2,
		lastJobId: "job",
		syncedAt: at,
	};
}

async function seed(
	db: ReturnType<typeof createSqliteDatabase>,
	input: { status?: string; idle?: string | null; synced?: string | null; eventId?: string | null } = {},
) {
	await db.run(
		`INSERT INTO kit_sessions
		(session_id, subject_id, purpose, agent_slug, status, created_at, last_event_at, idle_epoch, messages_synced_epoch, messages_synced_event_id)
		VALUES ('sess_1', 'member_1', 'experience', 'assistant', ?, ?, ?, ?, ?, ?)`,
		input.status ?? "idle",
		at,
		at,
		input.idle === undefined ? at : input.idle,
		input.synced === undefined ? at : input.synced,
		input.eventId === undefined ? null : input.eventId,
	);
}

const settled = (id: string) => ({ id, settled: true });

function historyOf(
	stores: ReturnType<typeof database>,
	gateway: {
		listMessagePage: () => Promise<{ messages: ListedSessionMessage[]; next_page_token: string | null }>;
	},
	tail: { id: string; settled: boolean } | null = null,
) {
	let listed = 0;
	let tails = 0;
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
		attempts: 2,
		jobs: stores.jobs,
		messages: stores.messages,
		sync,
		replica: (sessionId) => stores.sessionIndex.replica(sessionId),
		tail: async () => {
			tails += 1;
			return tail;
		},
	});
	return { history, calls: () => ({ listed, tails }) };
}

describe("会话历史读取", () => {
	it("末尾已定稿且编号一致时只核对末尾，不再拉完整列表", async () => {
		const stores = database();
		await seed(stores.db, { eventId: "evt_1" });
		await stores.messages.upsert([stored("evt_1", JSON.stringify(source("evt_1", "你好")))]);
		const { history, calls } = historyOf(
			stores,
			{ listMessagePage: () => Promise.reject(new Error("不应拉取")) },
			settled("evt_1"),
		);
		const page = await history.events("sess_1", { limit: 10 });
		expect(page.events.map((item) => item.event_id)).toEqual(["evt_1"]);
		expect(page.next_page_token).toBeNull();
		expect(calls()).toEqual({ listed: 0, tails: 1 });
	});

	it("空闲且代号未写下时补同步，并在结束后写下代号", async () => {
		const stores = database();
		await seed(stores.db, { synced: null });
		const { history, calls } = historyOf(stores, {
			listMessagePage: () => Promise.resolve({ messages: [message("evt_2", "回复")], next_page_token: null }),
		});
		const page = await history.events("sess_1");
		expect(page.events.map((item) => item.event_id)).toEqual(["evt_2"]);
		expect(calls().listed).toBe(1);
		expect((await stores.sessionIndex.replica("sess_1"))?.messagesSyncedEventId).toBe("evt_2");
		const again = historyOf(stores, { listMessagePage: () => Promise.reject(new Error("不应再拉")) }, settled("evt_2"));
		await again.history.events("sess_1");
		expect(again.calls()).toEqual({ listed: 0, tails: 1 });
	});

	it("最后一条还在生长时可以返回刚写入的页，但不记下编号", async () => {
		const stores = database();
		await seed(stores.db, { status: "running", synced: null });
		const growing = { ...message("evt_3", "半截"), status: "in_progress" };
		const { history } = historyOf(
			stores,
			{ listMessagePage: () => Promise.resolve({ messages: [growing], next_page_token: null }) },
			{ id: "evt_3", settled: false },
		);
		const page = await history.events("sess_1");
		expect(page.events.map((item) => item.event_id)).toEqual(["evt_3"]);
		expect((await stores.sessionIndex.replica("sess_1"))?.messagesSyncedEventId).toBeNull();
	});

	it("本地页按创建时间和事件编号翻页，云上游标无效", async () => {
		const stores = database();
		await seed(stores.db, { eventId: "evt_b" });
		await stores.messages.upsert(["evt_c", "evt_a", "evt_b"].map((eventId) => stored(eventId)));
		const { history, calls } = historyOf(
			stores,
			{ listMessagePage: () => Promise.reject(new Error("不应拉取")) },
			settled("evt_b"),
		);
		const first = await history.events("sess_1", { limit: 2 });
		expect(first.events.map((item) => item.event_id)).toEqual(["evt_c", "evt_a"]);
		expect(first.next_page_token).toMatch(/^kitm1\./);
		const second = await history.events("sess_1", { pageToken: first.next_page_token ?? "", limit: 2 });
		expect(second.events.map((item) => item.event_id)).toEqual(["evt_b"]);
		expect(second.next_page_token).toBeNull();
		await expect(history.events("sess_1", { pageToken: "page-2" })).rejects.toMatchObject({
			code: "invalid_request",
		});
		expect(calls()).toEqual({ listed: 0, tails: 1 });
	});

	it("请求取消时停止补同步", async () => {
		const stores = database();
		await seed(stores.db, { synced: null });
		const controller = new AbortController();
		const { history } = historyOf(stores, {
			listMessagePage: () => {
				controller.abort();
				return Promise.reject(new DOMException("已取消", "AbortError"));
			},
		});
		await expect(history.events("sess_1", { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
		expect(await stores.jobs.inflight("sess_1")).toBe("queued");
	});

	it("同步失败返回错误，不再问云上", async () => {
		const stores = database();
		await seed(stores.db, { synced: null });
		const failing = historyOf(stores, {
			listMessagePage: () => Promise.reject(new KitError("provider_error", "上游失败", { retryable: true })),
		});
		await expect(failing.history.events("sess_1")).rejects.toMatchObject({ code: "provider_error", retryable: true });
		expect(failing.calls().listed).toBe(2);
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
		const { history, calls } = historyOf(stores, {
			listMessagePage: () => Promise.resolve({ messages: [statusMessage, reply], next_page_token: null }),
		});
		const page = await history.events("sess_1");
		expect(page.events.map((item) => item.event_id)).toEqual(["evt_z_status", "evt_a_reply"]);
		expect(page.events[0]?.type).toBe("session_status");
		expect((await stores.sessionIndex.replica("sess_1"))?.messagesSyncedEventId).toBe("evt_a_reply");
		const again = historyOf(
			stores,
			{ listMessagePage: () => Promise.reject(new Error("不应再拉")) },
			settled("evt_a_reply"),
		);
		const rest = await again.history.events("sess_1", { afterId: "evt_z_status" });
		expect(rest.events.map((item) => item.event_id)).toEqual(["evt_a_reply"]);
		expect(again.calls().listed).toBe(0);
		expect(calls().listed).toBe(1);
	});

	it("未配置消息存储时直接返回错误", async () => {
		const stores = database();
		await seed(stores.db);
		const history = createSessionHistory({
			attempts: 1,
			jobs: stores.jobs,
			messages: createUnavailableSessionMessageStore(),
			sync: createSessionMessageSync({
				jobs: stores.jobs,
				messages: createUnavailableSessionMessageStore(),
				gateway: { listMessagePage: () => Promise.reject(new Error("不应拉取")) },
			}),
			replica: (sessionId) => stores.sessionIndex.replica(sessionId),
			tail: () => Promise.reject(new Error("不应问云上")),
		});
		await expect(history.events("sess_1")).rejects.toMatchObject({ code: "internal", message: "会话消息存储未配置" });
	});

	it("云上没有消息时，空的完整副本用空编号记住", async () => {
		const stores = database();
		await seed(stores.db, { synced: null });
		const { history, calls } = historyOf(stores, {
			listMessagePage: () => Promise.resolve({ messages: [], next_page_token: null }),
		});
		const page = await history.events("sess_1");
		expect(page.events).toEqual([]);
		expect(calls().listed).toBe(1);
		expect((await stores.sessionIndex.replica("sess_1"))?.messagesSyncedEventId).toBe("");
		const again = historyOf(stores, { listMessagePage: () => Promise.reject(new Error("不应再拉")) });
		await again.history.events("sess_1");
		expect(again.calls()).toEqual({ listed: 0, tails: 1 });
	});

	it("末尾编号变了就当场拉完整列表", async () => {
		const stores = database();
		await seed(stores.db, { eventId: "evt_old" });
		await stores.messages.upsert([stored("evt_old")]);
		const { history, calls } = historyOf(
			stores,
			{ listMessagePage: () => Promise.resolve({ messages: [message("evt_new", "新的")], next_page_token: null }) },
			settled("evt_new"),
		);
		const page = await history.events("sess_1");
		expect(page.events.map((item) => item.event_id)).toEqual(["evt_new"]);
		expect(calls()).toEqual({ listed: 1, tails: 1 });
		expect((await stores.sessionIndex.replica("sess_1"))?.messagesSyncedEventId).toBe("evt_new");
	});

	it("定稿看这条事件还会不会被改写", () => {
		expect(listedMessageSettled(message("evt_done", "好"))).toBe(true);
		expect(listedMessageSettled({ ...message("evt_open", "半截"), status: "in_progress" })).toBe(false);
		const running: SessionEvent = {
			event_id: "evt_run",
			type: "session_status",
			created_at: at,
			content: [{ type: "data", data: { session_status: "running" } }],
		};
		const waiting: SessionEvent = {
			event_id: "evt_wait",
			type: "session_status",
			created_at: at,
			content: [{ type: "data", data: { session_status: "idle", stop_reason: { type: "requires_action" } } }],
		};
		const frame = (event: SessionEvent): ListedSessionMessage => {
			const id = event.event_id ?? "";
			return {
				...message(id, ""),
				type: "session_status",
				role: "",
				content: event.content,
				source: {
					type: "status",
					raw_type: "session_status",
					id,
					raw: { id },
					snapshot: event,
				},
			};
		};
		expect(listedMessageSettled(frame(running))).toBe(false);
		expect(listedMessageSettled(frame(waiting))).toBe(true);
	});
});
