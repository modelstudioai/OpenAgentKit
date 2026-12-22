import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionEvent } from "@openagentkit/sdk/protocol";
import type { ProviderSessionEvent } from "@openagentpack/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { KitSessionsEntity } from "../entity/tables/kit-sessions.entity.ts";
import type { ListedSessionMessage } from "../gateway/session-messages.ts";
import { AgentAccessService } from "../service/shared/agent-access.ts";
import { SessionIndexService } from "../service/shared/session/session-index.ts";
import { openDatabase } from "../store/db.ts";
import { createSessionMessageJobStore } from "../store/session-message-jobs.ts";
import {
	createMemorySessionMessageStore,
	createUnavailableSessionMessageStore,
	type SessionMessageRow,
} from "../store/session-messages.ts";
import { createSqliteDatabase } from "../store/sqlite.ts";
import { createSessionHistory } from "./session-history.ts";
import { createSessionMessageSync } from "./session-message-sync.ts";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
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

async function database() {
	const dir = mkdtempSync(join(tmpdir(), "kit-history-"));
	const sqlite = await openDatabase(dir);
	const db = createSqliteDatabase(sqlite);
	await db.initializeEntities();
	cleanup.push(async () => {
		await db.close();
		rmSync(dir, { recursive: true, force: true });
	});
	const sessionIndex = new SessionIndexService(db, new AgentAccessService(db, { agentAccessMode: "prepare" }));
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
	stores: Awaited<ReturnType<typeof database>>,
	input: { status?: string; synced?: string | null; eventId?: string | null } = {},
) {
	await stores.sessionIndex.create({
		sessionId: "sess_1",
		subjectId: "member_1",
		agentSlug: "assistant",
	});
	if (input.status && input.status !== "idle") await stores.sessionIndex.setStatus("sess_1", input.status);
	if (input.synced === null) {
		await stores.db.write((manager) =>
			manager.update(
				KitSessionsEntity,
				{ session_id: "sess_1" },
				{ messages_synced_epoch: null, messages_synced_event_id: null },
			),
		);
		return;
	}
	if (input.eventId !== undefined) {
		await stores.sessionIndex.publishMessageEpoch("sess_1", input.synced ?? at, input.eventId);
	}
}

const settled = (id: string) => ({ id, settled: true });

function historyOf(
	stores: Awaited<ReturnType<typeof database>>,
	gateway: {
		listMessagePage: (
			pageToken?: string,
		) => Promise<{ messages: ListedSessionMessage[]; next_page_token: string | null }>;
	},
	tail: { id: string; settled: boolean } | null = null,
) {
	let listed = 0;
	let tails = 0;
	const sync = createSessionMessageSync({
		jobs: stores.jobs,
		messages: stores.messages,
		gateway: {
			async listMessagePage(_sessionId, query) {
				listed += 1;
				return gateway.listMessagePage(query?.pageToken);
			},
		},
		epochs: {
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
		providerEvents: async () => {
			throw new Error("不应读云上整页");
		},
	});
	return { history, sync, calls: () => ({ listed, tails }) };
}

describe("会话历史读取", () => {
	it("末尾已定稿且编号一致时只核对末尾，不再拉完整列表", async () => {
		const stores = await database();
		await seed(stores);
		await stores.messages.upsert([stored("evt_1", JSON.stringify(source("evt_1", "你好")))]);
		await stores.messages.rememberReplica("sess_1", ["evt_1"]);
		await stores.sessionIndex.publishMessageEpoch("sess_1", (await stores.messages.revision("sess_1"))!, "evt_1");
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
		const stores = await database();
		await seed(stores, { synced: null });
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
		const stores = await database();
		await seed(stores, { status: "running", synced: null });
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

	it("未配置正文库时直接读云上事件页，不补同步也不写本地", async () => {
		const stores = await database();
		await seed(stores);
		const cloud: SessionEvent = {
			event_id: "evt_cloud",
			type: "message",
			role: "user",
			created_at: at,
			content: [{ type: "text", text: "云上" }],
		};
		let listed = 0;
		let tails = 0;
		let pages = 0;
		const history = createSessionHistory({
			attempts: 1,
			jobs: stores.jobs,
			messages: createUnavailableSessionMessageStore(),
			sync: createSessionMessageSync({
				jobs: stores.jobs,
				messages: createUnavailableSessionMessageStore(),
				gateway: {
					listMessagePage: async () => {
						listed += 1;
						return { messages: [], next_page_token: null };
					},
				},
			}),
			replica: (sessionId) => stores.sessionIndex.replica(sessionId),
			tail: async () => {
				tails += 1;
				return null;
			},
			providerEvents: async (sessionId, query) => {
				pages += 1;
				expect(sessionId).toBe("sess_1");
				expect(query).toEqual({ limit: 20, pageToken: "prov_page", afterId: "evt_0" });
				return { events: [cloud], next_page_token: "prov_next" };
			},
		});
		await expect(history.events("sess_1", { pageToken: "prov_page", afterId: "evt_0", limit: 20 })).resolves.toEqual({
			events: [cloud],
			next_page_token: "prov_next",
		});
		expect({ listed, tails, pages }).toEqual({ listed: 0, tails: 0, pages: 1 });
	});

	it("云端为空但消息库还有正文时，不把副本当成已对齐", async () => {
		const stores = await database();
		await seed(stores, { eventId: "" });
		await stores.messages.upsert([stored("evt_ghost")]);
		const { history, calls } = historyOf(
			stores,
			{ listMessagePage: () => Promise.resolve({ messages: [], next_page_token: null }) },
			null,
		);
		const page = await history.events("sess_1");
		expect(page.events).toEqual([]);
		expect(calls().listed).toBe(1);
		expect(await stores.messages.page("sess_1", 10)).toEqual([]);
	});

	it("云上一条都没有且已记过空编号时直接返回空列表", async () => {
		const stores = await database();
		await seed(stores, { eventId: "" });
		const { history, calls } = historyOf(
			stores,
			{ listMessagePage: () => Promise.reject(new Error("不应拉取")) },
			null,
		);
		const page = await history.events("sess_1");
		expect(page.events).toEqual([]);
		expect(calls()).toEqual({ listed: 0, tails: 1 });
		expect((await stores.sessionIndex.replica("sess_1"))?.messagesSyncedEventId).toBe("");
	});

	it("末尾编号变更后在这次请求里补同步并更新编号", async () => {
		const stores = await database();
		await seed(stores, { eventId: "evt_old" });
		await stores.messages.upsert([stored("evt_old")]);
		const { history } = historyOf(
			stores,
			{ listMessagePage: () => Promise.resolve({ messages: [message("evt_new", "新")], next_page_token: null }) },
			settled("evt_new"),
		);
		const page = await history.events("sess_1");
		expect(page.events.map((item) => item.event_id)).toEqual(["evt_new"]);
		expect((await stores.sessionIndex.replica("sess_1"))?.messagesSyncedEventId).toBe("evt_new");
	});

	it("末条还在但中间缺一条时，不把残缺副本当成已对齐", async () => {
		const stores = await database();
		await seed(stores);
		await stores.messages.upsert([stored("u1"), stored("old"), stored("idle")]);
		await stores.messages.rememberReplica("sess_1", ["u1", "old", "idle"]);
		await stores.sessionIndex.publishMessageEpoch("sess_1", (await stores.messages.revision("sess_1"))!, "idle");
		await stores.messages.deleteMissing("sess_1", ["u1", "idle"]);
		const { history, calls } = historyOf(
			stores,
			{
				listMessagePage: () =>
					Promise.resolve({
						messages: [message("u1", "一"), message("idle", "停")],
						next_page_token: null,
					}),
			},
			settled("idle"),
		);
		const page = await history.events("sess_1");
		expect(page.events.map((item) => item.event_id)).toEqual(["u1", "idle"]);
		expect(calls().listed).toBe(1);
		const again = await history.events("sess_1");
		expect(again.events.map((item) => item.event_id)).toEqual(["u1", "idle"]);
		expect(calls().listed).toBe(1);
	});

	it("关系库末条还在但消息库没有这条时，不把空库当成空会话", async () => {
		const stores = await database();
		await seed(stores, { eventId: "evt_kept" });
		const { history, calls } = historyOf(
			stores,
			{ listMessagePage: () => Promise.resolve({ messages: [message("evt_kept", "还在")], next_page_token: null }) },
			settled("evt_kept"),
		);
		const page = await history.events("sess_1");
		expect(page.events.map((item) => item.event_id)).toEqual(["evt_kept"]);
		expect(calls().listed).toBe(1);
	});

	it("只恢复旧消息库时，末条和库内指纹都匹配也不能返回已经移除的事件", async () => {
		const stores = await database();
		await seed(stores);
		let cloud = ["u1", "old", "u2", "idle"];
		const gateway = {
			listMessagePage: async () => ({ messages: cloud.map((id) => message(id, id)), next_page_token: null }),
		};
		const original = historyOf(stores, gateway, settled("idle"));
		const first = await original.history.events("sess_1");
		expect(first.events.map((item) => item.event_id)).toEqual(cloud);

		cloud = ["u1", "u2", "idle"];
		const current = historyOf({ ...stores, messages: createMemorySessionMessageStore() }, gateway, settled("idle"));
		expect((await current.history.events("sess_1")).events.map((item) => item.event_id)).toEqual(cloud);
		expect(await stores.messages.matchesReplica("sess_1")).toBe(true);

		const restored = historyOf(stores, gateway, settled("idle"));
		for (let i = 0; i < 2; i++) {
			const page = await restored.history.events("sess_1");
			expect(page.events.map((item) => item.event_id)).toEqual(cloud);
		}
		expect(restored.calls().listed).toBe(1);
	});

	it("只回滚关系库时，重新领取比消息库更高的代次，写入同一编号的最终正文", async () => {
		const stores = await database();
		const restored = { ...(await database()), messages: stores.messages };
		await seed(stores);
		await seed(restored);
		const growing = historyOf(
			stores,
			{
				listMessagePage: async () => ({
					messages: [{ ...message("a", "仍在生成"), status: "in_progress" }],
					next_page_token: null,
				}),
			},
			{ id: "a", settled: false },
		);
		for (let i = 0; i < 3; i++) await growing.history.events("sess_1");
		expect(growing.calls().listed).toBe(3);
		const final = historyOf(
			restored,
			{ listMessagePage: async () => ({ messages: [message("a", "生成完成")], next_page_token: null }) },
			settled("a"),
		);
		for (let i = 0; i < 2; i++) {
			const page = await final.history.events("sess_1");
			expect(page.events).toMatchObject([{ event_id: "a", content: [{ text: "生成完成" }] }]);
		}
		expect(await stores.messages.currentGeneration("sess_1")).toBeGreaterThan(3);
		expect(final.calls().listed).toBe(1);
	});

	it("缺失的中间记录补回后，整页、后续页和 after_id 都按云端顺序读", async () => {
		const stores = await database();
		await seed(stores, { eventId: "c" });
		await stores.messages.upsert([stored("a"), stored("c")]);
		const cloud = ["a", "b", "c"];
		const { history, calls } = historyOf(
			stores,
			{ listMessagePage: async () => ({ messages: cloud.map((id) => message(id, id)), next_page_token: null }) },
			settled("c"),
		);
		const first = await history.events("sess_1", { limit: 2 });
		expect(first.events.map((item) => item.event_id)).toEqual(["a", "b"]);
		expect(first.next_page_token).toBeTruthy();
		const next = await history.events("sess_1", { pageToken: first.next_page_token! });
		expect(next.events.map((item) => item.event_id)).toEqual(["c"]);
		const full = await history.events("sess_1");
		expect(full.events.map((item) => item.event_id)).toEqual(cloud);
		const after = await history.events("sess_1", { afterId: "b" });
		expect(after.events.map((item) => item.event_id)).toEqual(["c"]);
		expect(calls().listed).toBe(1);
	});

	it("后台只改写了一部分正文时，旧游标必须重读首页，重建成功后仍不能跨版本续页", async () => {
		const stores = await database();
		await seed(stores);
		let cloud = ["a", "old", "idle"];
		let failSecondPage = false;
		const { history, sync, calls } = historyOf(
			stores,
			{
				listMessagePage: async (token) => {
					if (token === "p2") throw new Error("第二页临时失败");
					const messages = cloud.map((id) => message(id, id));
					if (failSecondPage) return { messages: messages.slice(0, 2), next_page_token: "p2" };
					return { messages, next_page_token: null };
				},
			},
			settled("idle"),
		);
		const first = await history.events("sess_1", { limit: 1 });
		expect(first.events.map((item) => item.event_id)).toEqual(["a"]);
		expect(first.next_page_token).toBeTruthy();
		const pageToken = first.next_page_token!;
		cloud = ["a", "new", "idle"];
		failSecondPage = true;
		await sync.accept({ webhookId: "wh_partial", sessionId: "sess_1", triggerType: "session.status_idled" });
		expect(await sync.runOnce()).toBe(true);
		expect(await stores.jobs.inflight("sess_1")).toBe("queued");
		const stale = { code: "provider_error", retryable: true };
		await expect(history.events("sess_1", { pageToken })).rejects.toMatchObject(stale);
		expect(calls()).toEqual({ listed: 3, tails: 1 });
		failSecondPage = false;
		const rebuilt = await history.events("sess_1");
		expect(rebuilt.events.map((item) => item.event_id)).toEqual(cloud);
		await expect(history.events("sess_1", { pageToken })).rejects.toMatchObject(stale);
		expect(calls().listed).toBe(4);
	});

	it("查询续页时恰好发布了同一组编号的新正文，也要拒绝旧游标", async () => {
		const stores = await database();
		await seed(stores);
		let text = "初稿";
		const { history, sync } = historyOf(
			stores,
			{
				listMessagePage: async () => ({
					messages: [message("a", "一"), message("b", text)],
					next_page_token: null,
				}),
			},
			settled("b"),
		);
		const first = await history.events("sess_1", { limit: 1 });
		expect(first.next_page_token).toBeTruthy();
		const read = stores.messages.page;
		stores.messages.page = async (...args) => {
			stores.messages.page = read;
			text = "终稿";
			await sync.accept({ webhookId: "wh_replaced", sessionId: "sess_1", triggerType: "session.status_idled" });
			expect(await sync.runOnce()).toBe(true);
			return read(...args);
		};
		await expect(history.events("sess_1", { pageToken: first.next_page_token! })).rejects.toMatchObject({
			code: "provider_error",
			retryable: true,
		});
		const updated = await history.events("sess_1");
		expect(updated.events.at(-1)).toMatchObject({ event_id: "b", content: [{ text: "终稿" }] });
	});

	it("历史接手续传任务时从第一页重建，不再返回上游已移除的事件", async () => {
		const stores = await database();
		await seed(stores, { synced: null });
		let mode: "initial" | "partial" | "rebuilt" = "initial";
		const sync = createSessionMessageSync({
			jobs: stores.jobs,
			messages: stores.messages,
			gateway: {
				listMessagePage: async (_sessionId, query) => {
					if (mode === "initial") {
						return {
							messages: [message("u1", "一"), message("old", "旧"), message("u2", "二"), message("idle", "停")],
							next_page_token: null,
						};
					}
					if (mode === "partial") {
						if (!query?.pageToken) return { messages: [message("u1", "一")], next_page_token: "p2" };
						throw new Error("第二页临时失败");
					}
					return { messages: [message("u1", "一"), message("u2", "二"), message("idle", "停")], next_page_token: null };
				},
			},
			epochs: {
				publish: (sessionId, epoch, eventId) => stores.sessionIndex.publishMessageEpoch(sessionId, epoch, eventId),
			},
		});
		const history = createSessionHistory({
			attempts: 3,
			jobs: stores.jobs,
			messages: stores.messages,
			sync,
			replica: (sessionId) => stores.sessionIndex.replica(sessionId),
			tail: async () => settled("idle"),
			providerEvents: async () => {
				throw new Error("不应读云上整页");
			},
		});
		expect((await history.events("sess_1")).events.map((item) => item.event_id)).toEqual(["u1", "old", "u2", "idle"]);
		mode = "partial";
		await sync.accept({ webhookId: "wh_resume", sessionId: "sess_1", triggerType: "session.status_idled" });
		expect(await sync.runOnce()).toBe(true);
		mode = "rebuilt";
		const first = await history.events("sess_1");
		expect(first.events.map((item) => item.event_id)).toEqual(["u1", "u2", "idle"]);
		const second = await history.events("sess_1");
		expect(second.events.map((item) => item.event_id)).toEqual(["u1", "u2", "idle"]);
	});

	it("补同步写到一半出现更新任务时，不返回云上已删除的事件，后续页也不再翻到它", async () => {
		const stores = await database();
		await seed(stores, { synced: null });
		await stores.messages.upsert([stored("evt_old")]);
		const { history, messages, open, release } = gatedHistory(stores, () => ({
			messages: [message("evt_kept", "留"), message("evt_tail", "尾")],
			next_page_token: null,
		}));
		const pending = history.events("sess_1", { limit: 1 });
		await open;
		await stores.jobs.accept({
			webhookId: "wh_new",
			sessionId: "sess_1",
			triggerType: "session.status_idled",
			now: at,
		});
		release();
		const first = await pending;
		expect(first.events.map((item) => item.event_id)).toEqual(["evt_kept"]);
		expect(first.next_page_token?.startsWith("kitm1.")).toBe(true);
		const second = await history.events("sess_1", { pageToken: first.next_page_token ?? "", limit: 1 });
		expect(second.events.map((item) => item.event_id)).toEqual(["evt_tail"]);
		expect(await messages.hasVisible("sess_1", "evt_old")).toBe(false);
	});

	it("删缺期间出现更新任务时，不把这一轮快照交给历史", async () => {
		const stores = await database();
		await seed(stores, { synced: null });
		await stores.messages.upsert([stored("evt_old")]);
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let entered!: () => void;
		const open = new Promise<void>((resolve) => {
			entered = resolve;
		});
		let held = false;
		let reads = 0;
		const inner = stores.messages;
		const messages = {
			...inner,
			deleteMissing: async (sessionId: string, seenIds: readonly string[], generation?: number) => {
				if (!held) {
					held = true;
					entered();
					await gate;
				}
				await inner.deleteMissing(sessionId, seenIds, generation);
			},
		};
		const sync = createSessionMessageSync({
			jobs: stores.jobs,
			messages,
			gateway: {
				listMessagePage: async () => {
					reads += 1;
					if (reads === 1) return { messages: [message("evt_kept", "留")], next_page_token: null };
					return { messages: [message("evt_kept", "留"), message("evt_new", "新")], next_page_token: null };
				},
			},
			epochs: {
				publish: (sessionId, epoch, eventId) => stores.sessionIndex.publishMessageEpoch(sessionId, epoch, eventId),
			},
		});
		const history = createSessionHistory({
			attempts: 3,
			jobs: stores.jobs,
			messages,
			sync,
			replica: (sessionId) => stores.sessionIndex.replica(sessionId),
			tail: async () => settled("evt_new"),
			providerEvents: async () => {
				throw new Error("不应读云上整页");
			},
		});
		const pending = history.events("sess_1");
		await open;
		await stores.jobs.accept({
			webhookId: "wh_late",
			sessionId: "sess_1",
			triggerType: "session.status_idled",
			now: at,
		});
		release();
		const page = await pending;
		expect(page.events.map((item) => item.event_id)).toEqual(["evt_kept", "evt_new"]);
		expect((await stores.sessionIndex.replica("sess_1"))?.messagesSyncedEventId).toBe("evt_new");
		expect(await messages.hasVisible("sess_1", "evt_old")).toBe(false);
	});

	it("更新任务没拉完时，历史接口报错，不把未删缺的副本返回", async () => {
		const stores = await database();
		await seed(stores, { synced: null });
		await stores.messages.upsert([stored("evt_old")]);
		let reads = 0;
		const { history, open, release } = gatedHistory(
			stores,
			() => {
				reads += 1;
				if (reads === 1) return { messages: [message("evt_kept", "留")], next_page_token: null };
				throw new Error("第二遍拉取失败");
			},
			1,
		);
		const pending = history.events("sess_1");
		await open;
		await stores.jobs.accept({
			webhookId: "wh_new",
			sessionId: "sess_1",
			triggerType: "session.status_idled",
			now: at,
		});
		release();
		await expect(pending).rejects.toThrow("会话消息尚未同步到本地");
	});
});

function gatedHistory(
	stores: Awaited<ReturnType<typeof database>>,
	list: () => { messages: ListedSessionMessage[]; next_page_token: string | null },
	attempts = 3,
) {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let entered!: () => void;
	const open = new Promise<void>((resolve) => {
		entered = resolve;
	});
	let held = false;
	const inner = stores.messages;
	const messages = {
		...inner,
		upsert: async (rows: Parameters<typeof inner.upsert>[0], generation?: number) => {
			if (!held) {
				held = true;
				entered();
				await gate;
			}
			await inner.upsert(rows, generation);
		},
	};
	const sync = createSessionMessageSync({
		jobs: stores.jobs,
		messages,
		gateway: { listMessagePage: async () => list() },
		epochs: {
			publish: (sessionId, epoch, eventId) => stores.sessionIndex.publishMessageEpoch(sessionId, epoch, eventId),
		},
	});
	const history = createSessionHistory({
		attempts,
		jobs: stores.jobs,
		messages,
		sync,
		replica: (sessionId) => stores.sessionIndex.replica(sessionId),
		tail: async () => settled("evt_tail"),
		providerEvents: async () => {
			throw new Error("不应读云上整页");
		},
	});
	return { history, messages, open, release };
}
