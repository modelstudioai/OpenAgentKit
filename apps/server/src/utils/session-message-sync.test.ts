import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KitError } from "@openagentkit/sdk/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { KitSessionMessageJobsEntity } from "../entity/tables/kit-session-message-jobs.entity.ts";
import { KitSessionsEntity } from "../entity/tables/kit-sessions.entity.ts";
import type { ListedSessionMessage } from "../gateway/session-messages.ts";
import { openDatabase } from "../store/db.ts";
import { createSessionMessageJobStore } from "../store/session-message-jobs.ts";
import { createMemorySessionMessageStore } from "../store/session-messages.ts";
import { createSqliteDatabase } from "../store/sqlite.ts";
import { createSessionMessageSync } from "./session-message-sync.ts";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
});

function message(id: string, text = "你好"): ListedSessionMessage {
	return {
		id,
		object: "message",
		status: "completed",
		role: "user",
		type: "message",
		created_at: "2026-11-20T00:00:00.000Z",
		content: [{ type: "text", text }],
		metadata: null,
		is_error: null,
	};
}

async function database() {
	const dir = mkdtempSync(join(tmpdir(), "kit-message-sync-"));
	const sqlite = await openDatabase(dir);
	const db = createSqliteDatabase(sqlite);
	await db.initializeEntities();
	cleanup.push(async () => {
		await db.close();
		rmSync(dir, { recursive: true, force: true });
	});
	return db;
}

async function seedSession(db: Awaited<ReturnType<typeof database>>, sessionId = "sess_1") {
	await db.write((manager) =>
		manager.insert(KitSessionsEntity, {
			session_id: sessionId,
			subject_id: "member_1",
			purpose: "experience",
			agent_slug: "assistant",
			created_at: "2026-11-20T00:00:00.000Z",
			last_event_at: "2026-11-20T00:00:00.000Z",
			idle_epoch: "2026-11-20T00:00:00.000Z",
			status: "idle",
		}),
	);
}

describe("终态消息写入", () => {
	it("同一个通知不插第二行，同一会话还在排队就并到那一行", async () => {
		const db = await database();
		const jobs = createSessionMessageJobStore(db);
		const now = "2026-11-20T00:00:00.000Z";
		expect(
			await jobs.accept({ webhookId: "wh_1", sessionId: "sess_1", triggerType: "session.status_idled", now }),
		).toBe("inserted");
		expect(
			await jobs.accept({ webhookId: "wh_1", sessionId: "sess_1", triggerType: "session.status_terminated", now }),
		).toBe("duplicate");
		expect(
			await jobs.accept({ webhookId: "wh_2", sessionId: "sess_1", triggerType: "session.thread_idled", now }),
		).toBe("merged");
		const rows = await db.read((manager) =>
			manager.find(KitSessionMessageJobsEntity, {
				order: { created_at: "ASC" },
				select: { webhook_id: true, status: true, trigger_type: true },
			}),
		);
		expect(rows).toEqual([
			{ webhook_id: "wh_1", status: "queued", trigger_type: "session.thread_idled" },
			{ webhook_id: "wh_2", status: "merged", trigger_type: "session.thread_idled" },
		]);
	});

	it("从第一页写到最后，并删掉云上已经没有的消息", async () => {
		const db = await database();
		await seedSession(db);
		const pages = [
			{ messages: [message("evt_1"), message("evt_old")], next_page_token: null as string | null },
			{ messages: [message("evt_1", "更新后的话")], next_page_token: null },
		];
		const messages = createMemorySessionMessageStore();
		const sync = createSessionMessageSync({
			jobs: createSessionMessageJobStore(db),
			messages,
			gateway: {
				listMessagePage: async () => pages.shift() ?? pages[0]!,
			},
			now: () => new Date("2026-11-20T00:00:00.000Z"),
		});
		await sync.accept({ webhookId: "wh_1", sessionId: "sess_1", triggerType: "session.status_idled" });
		expect(await sync.runOnce()).toBe(true);
		await sync.accept({ webhookId: "wh_2", sessionId: "sess_1", triggerType: "session.status_terminated" });
		expect(await sync.runOnce()).toBe(true);
		const rows = await messages.page("sess_1", 10);
		expect(
			rows.map((row) => ({ event_id: row.event_id, content_json: row.content_json, ordinal: row.ordinal })),
		).toEqual([
			{ event_id: "evt_1", content_json: JSON.stringify([{ type: "text", text: "更新后的话" }]), ordinal: 0 },
		]);
	});

	it("单条超限不写这一行，任务失败", async () => {
		const db = await database();
		await seedSession(db);
		const messages = createMemorySessionMessageStore();
		const sync = createSessionMessageSync({
			jobs: createSessionMessageJobStore(db),
			messages,
			gateway: {
				listMessagePage: async () => ({ messages: [message("evt_big", "这条太长了")], next_page_token: null }),
			},
			messageMaxBytes: 8,
		});
		await sync.accept({ webhookId: "wh_1", sessionId: "sess_1", triggerType: "session.status_idled" });
		expect(await sync.runOnce()).toBe(true);
		const row = await db.read((manager) =>
			manager.findOne(KitSessionMessageJobsEntity, {
				where: {},
				select: { status: true, error_code: true },
			}),
		);
		expect(row).toEqual({ status: "failed", error_code: "oversized_message" });
		expect(await messages.page("sess_1", 10)).toEqual([]);
	});

	it("云上暂时失败会延后，不是 Kit 会话则跳过", async () => {
		const db = await database();
		const sync = createSessionMessageSync({
			jobs: createSessionMessageJobStore(db),
			messages: createMemorySessionMessageStore(),
			gateway: {
				listMessagePage: async () => {
					throw new KitError("provider_error", "列出会话消息失败，请稍后重试", { retryable: true });
				},
			},
			now: () => new Date("2026-11-20T00:00:00.000Z"),
		});
		await seedSession(db);
		await sync.accept({ webhookId: "wh_retry", sessionId: "sess_1", triggerType: "session.status_idled" });
		expect(await sync.runOnce()).toBe(true);
		expect(
			await db.read((manager) =>
				manager.findOne(KitSessionMessageJobsEntity, {
					where: { webhook_id: "wh_retry" },
					select: { status: true, attempts: true },
				}),
			),
		).toEqual({ status: "queued", attempts: 1 });
		expect(await sync.runOnce()).toBe(false);
		await sync.accept({ webhookId: "wh_skip", sessionId: "sess_unknown", triggerType: "session.status_idled" });
		expect(await sync.runOnce()).toBe(true);
		expect(
			await db.read((manager) =>
				manager.findOne(KitSessionMessageJobsEntity, {
					where: { webhook_id: "wh_skip" },
					select: { status: true, error_code: true },
				}),
			),
		).toEqual({ status: "skipped", error_code: "not_kit_session" });
	});

	it("正文写入失败后任务会重排，不卡住 running", async () => {
		const db = await database();
		await seedSession(db);
		const messages = createMemorySessionMessageStore();
		const original = messages.upsert.bind(messages);
		let failed = false;
		messages.upsert = async (rows) => {
			if (!failed) {
				failed = true;
				throw new Error("mongo down");
			}
			return original(rows);
		};
		const sync = createSessionMessageSync({
			jobs: createSessionMessageJobStore(db),
			messages,
			gateway: {
				listMessagePage: async () => ({ messages: [message("evt_1")], next_page_token: null }),
			},
			leaseMs: 50,
			now: () => new Date("2026-11-20T00:00:00.000Z"),
		});
		await sync.accept({ webhookId: "wh_store", sessionId: "sess_1", triggerType: "session.status_idled" });
		expect(await sync.runOnce()).toBe(true);
		expect(
			await db.read((manager) =>
				manager.findOne(KitSessionMessageJobsEntity, {
					where: { webhook_id: "wh_store" },
					select: { status: true, attempts: true, error_code: true },
				}),
			),
		).toEqual({ status: "queued", attempts: 1, error_code: "store_error" });
	});

	it("循环分页游标时任务失败，不占住后台", async () => {
		const db = await database();
		await seedSession(db);
		const tokens = ["A", "B", "A"];
		let calls = 0;
		const sync = createSessionMessageSync({
			jobs: createSessionMessageJobStore(db),
			messages: createMemorySessionMessageStore(),
			gateway: {
				listMessagePage: async (_sessionId, options) => {
					calls += 1;
					const token = options?.pageToken ?? null;
					const next = tokens[token === null ? 0 : tokens.indexOf(token) + 1] ?? null;
					return { messages: [message(`evt_${calls}`)], next_page_token: next };
				},
			},
		});
		await sync.accept({ webhookId: "wh_loop", sessionId: "sess_1", triggerType: "session.status_idled" });
		expect(await sync.runOnce()).toBe(true);
		expect(
			await db.read((manager) =>
				manager.findOne(KitSessionMessageJobsEntity, {
					where: { webhook_id: "wh_loop" },
					select: { status: true, error_code: true },
				}),
			),
		).toEqual({ status: "failed", error_code: "cursor_repeat" });
		expect(calls).toBeLessThan(10);
	});

	it("删除会话正文后集合为空", async () => {
		const messages = createMemorySessionMessageStore();
		await messages.upsert([
			{
				sessionId: "sess_1",
				eventId: "evt_1",
				ordinal: 0,
				object: "message",
				status: "completed",
				role: "user",
				type: "message",
				createdAt: "2026-11-20T00:00:00.000Z",
				isError: null,
				contentJson: "[]",
				metadataJson: null,
				rawJson: null,
				subjectId: "member_1",
				purpose: "experience",
				storedBytes: 2,
				lastJobId: "job_1",
				syncedAt: "2026-11-20T00:00:00.000Z",
			},
		]);
		await messages.deleteSession("sess_1");
		expect(await messages.page("sess_1", 10)).toEqual([]);
	});

	it("相同无 ID 终态按次序区分，两轮对话都可见", async () => {
		const db = await database();
		await seedSession(db);
		const idle = message("kit.noid.same", "idle");
		idle.type = "session_status";
		idle.role = "";
		const pages = [
			{ messages: [message("e1"), { ...idle }], next_page_token: null as string | null },
			{
				messages: [message("e1"), { ...idle }, message("e2"), { ...idle }],
				next_page_token: null,
			},
		];
		const messages = createMemorySessionMessageStore();
		const sync = createSessionMessageSync({
			jobs: createSessionMessageJobStore(db),
			messages,
			gateway: {
				listMessagePage: async () => pages.shift() ?? pages[0]!,
			},
		});
		await sync.accept({ webhookId: "wh_idle_1", sessionId: "sess_1", triggerType: "session.status_idled" });
		expect(await sync.runOnce()).toBe(true);
		expect((await messages.page("sess_1", 10)).map((row) => row.event_id)).toHaveLength(2);
		await sync.accept({ webhookId: "wh_idle_2", sessionId: "sess_1", triggerType: "session.status_idled" });
		expect(await sync.runOnce()).toBe(true);
		const ids = (await messages.page("sess_1", 10)).map((row) => row.event_id);
		expect(ids).toHaveLength(4);
		expect(ids[0]).toBe("e1");
		expect(ids[2]).toBe("e2");
		expect(ids[1]).not.toBe(ids[3]);
		expect(ids[1]?.startsWith("kit.noid.")).toBe(true);
		expect(ids[3]?.startsWith("kit.noid.")).toBe(true);
	});

	it("租约过期后旧代次不能覆盖新正文", async () => {
		const db = await database();
		await seedSession(db);
		const jobs = createSessionMessageJobStore(db);
		const messages = createMemorySessionMessageStore();
		let releaseGen1!: () => void;
		const gate = new Promise<void>((resolve) => {
			releaseGen1 = resolve;
		});
		let generationReads = 0;
		const sync = createSessionMessageSync({
			jobs,
			messages,
			gateway: {
				listMessagePage: async () => {
					generationReads += 1;
					if (generationReads === 1) {
						await gate;
						return { messages: [message("evt_a", "旧版 A")], next_page_token: null };
					}
					return {
						messages: [message("evt_a", "新版 A"), message("evt_b", "新增 B")],
						next_page_token: null,
					};
				},
			},
			leaseMs: 50,
			now: () => new Date("2026-11-20T00:00:00.000Z"),
		});
		await sync.accept({ webhookId: "wh_gen1", sessionId: "sess_1", triggerType: "session.status_idled" });
		const gen1 = sync.runOnce();
		await new Promise((resolve) => setTimeout(resolve, 10));
		await jobs.recover(new Date("2026-11-20T00:03:00.000Z").toISOString());
		await sync.accept({ webhookId: "wh_gen2", sessionId: "sess_1", triggerType: "session.status_idled" });
		expect(await sync.runOnce()).toBe(true);
		const afterGen2 = await messages.page("sess_1", 10);
		expect(afterGen2.map((row) => ({ id: row.event_id, text: row.content_json }))).toEqual([
			{ id: "evt_a", text: JSON.stringify([{ type: "text", text: "新版 A" }]) },
			{ id: "evt_b", text: JSON.stringify([{ type: "text", text: "新增 B" }]) },
		]);
		releaseGen1();
		await gen1;
		const afterStale = await messages.page("sess_1", 10);
		expect(afterStale.map((row) => ({ id: row.event_id, text: row.content_json }))).toEqual([
			{ id: "evt_a", text: JSON.stringify([{ type: "text", text: "新版 A" }]) },
			{ id: "evt_b", text: JSON.stringify([{ type: "text", text: "新增 B" }]) },
		]);
	});
});
