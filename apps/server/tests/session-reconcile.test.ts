import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KitError } from "@openagentkit/sdk/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionReconcileConfig } from "../src/config.ts";
import { KitSessionMessageJobsEntity } from "../src/entity/tables/kit-session-message-jobs.entity.ts";
import { KitSessionReconcileCheckedEntity } from "../src/entity/tables/kit-session-reconcile-checked.entity.ts";
import { KitSessionReconcilePendingEntity } from "../src/entity/tables/kit-session-reconcile-pending.entity.ts";
import { KitSessionReconcileProgressEntity } from "../src/entity/tables/kit-session-reconcile-progress.entity.ts";
import { KitSessionsEntity } from "../src/entity/tables/kit-sessions.entity.ts";
import type { ListedSessionMessage } from "../src/gateway/session-messages.ts";
import { AgentAccessService } from "../src/service/shared/agent-access.ts";
import { SessionIndexService } from "../src/service/shared/session/session-index.ts";
import { SessionReconcileService } from "../src/service/shared/session/session-reconcile.ts";
import { SessionUsageSnapshotService } from "../src/service/shared/usage/session-usage-snapshot.ts";
import { openDatabase } from "../src/store/db.ts";
import { createSessionMessageJobStore } from "../src/store/session-message-jobs.ts";
import { createMemorySessionMessageStore, type SessionMessageRow } from "../src/store/session-messages.ts";
import { createSqliteDatabase } from "../src/store/sqlite.ts";
import { createSessionHistory } from "../src/utils/session-history.ts";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
});

const config: SessionReconcileConfig = {
	enabled: true,
	timeZone: "Asia/Shanghai",
	startAt: "00:00",
	restAt: "04:00",
	until: "06:00",
	concurrency: 2,
	startHour: 0,
	startMinute: 0,
};

const windowStart = "2026-12-23T16:00:00.000Z";
const recentAt = "2026-12-23T12:00:00.000Z";
const oldAt = "2026-12-20T00:00:00.000Z";

function listed(id: string, extra: Partial<ListedSessionMessage> = {}): ListedSessionMessage {
	return {
		id,
		object: "message",
		status: "completed",
		role: "user",
		type: "message",
		created_at: recentAt,
		content: [{ type: "text", text: "你好" }],
		metadata: null,
		is_error: null,
		...extra,
	};
}

function stored(sessionId: string, eventId: string): SessionMessageRow {
	return {
		sessionId,
		eventId,
		ordinal: 0,
		object: "message",
		status: "completed",
		role: "user",
		type: "message",
		createdAt: recentAt,
		isError: null,
		contentJson: "[]",
		metadataJson: null,
		rawJson: null,
		subjectId: "member_1",
		purpose: "experience",
		storedBytes: 2,
		lastJobId: "job",
		syncedAt: recentAt,
	};
}

async function fixture(now = new Date("2026-12-23T16:30:00.000Z")) {
	const dir = mkdtempSync(join(tmpdir(), "kit-reconcile-"));
	const sqlite = await openDatabase(dir);
	const db = createSqliteDatabase(sqlite);
	await db.initializeEntities();
	cleanup.push(async () => {
		await db.close();
		rmSync(dir, { recursive: true, force: true });
	});
	const jobs = createSessionMessageJobStore(db);
	const messages = createMemorySessionMessageStore();
	const tails = new Map<string, ListedSessionMessage | null | Error>();
	let clock = now;
	let wakes = 0;
	const service = (extra: Partial<ConstructorParameters<typeof SessionReconcileService>[0]> = {}) =>
		new SessionReconcileService({
			db,
			jobs,
			messages,
			gateway: {
				listMessageTail: async (sessionId) => {
					if (!tails.has(sessionId)) return listed("evt_1");
					const tail = tails.get(sessionId);
					if (tail instanceof Error) throw tail;
					return tail ?? null;
				},
			},
			config,
			wake: () => {
				wakes += 1;
			},
			now: () => clock,
			sleep: async () => undefined,
			...extra,
		});
	return {
		db,
		jobs,
		messages,
		tails,
		service,
		wakes: () => wakes,
		setNow: (value: Date) => {
			clock = value;
		},
	};
}

async function seedSession(
	stores: Awaited<ReturnType<typeof fixture>>,
	input: {
		sessionId: string;
		purpose?: "experience" | "admin_debug";
		status?: string;
		lastEventAt?: string | null;
		createdAt?: string;
		eventId?: string | null;
		epoch?: string | null;
		aligned?: boolean;
		subjectId?: string;
	},
) {
	const eventId = input.eventId === undefined ? "evt_1" : input.eventId;
	let epoch = input.epoch === undefined ? "rev" : input.epoch;
	if (input.aligned !== false && eventId) {
		await stores.messages.upsert([stored(input.sessionId, eventId === "" ? "evt_empty" : eventId)]);
		if (eventId !== "") epoch = await stores.messages.rememberReplica(input.sessionId, [eventId], 0);
	}
	await stores.db.write((manager) =>
		manager.insert(KitSessionsEntity, {
			session_id: input.sessionId,
			subject_id: input.subjectId ?? "member_1",
			purpose: input.purpose ?? "experience",
			agent_slug: input.purpose === "admin_debug" ? null : "assistant",
			remote_agent_id: input.purpose === "admin_debug" ? "agent_1" : null,
			debug_source: input.purpose === "admin_debug" ? "template" : null,
			created_at: input.createdAt ?? oldAt,
			last_event_at: input.lastEventAt === undefined ? recentAt : input.lastEventAt,
			status: input.status ?? "idle",
			messages_synced_event_id: eventId,
			messages_synced_epoch: epoch,
		}),
	);
	stores.tails.set(input.sessionId, eventId ? listed(eventId) : null);
}

async function pendingOf(stores: Awaited<ReturnType<typeof fixture>>, sessionId: string) {
	return stores.db.read((manager) => manager.findOneBy(KitSessionReconcilePendingEntity, { session_id: sessionId }));
}

async function progressOf(stores: Awaited<ReturnType<typeof fixture>>) {
	return stores.db.read((manager) => manager.findOneBy(KitSessionReconcileProgressEntity, { id: 1 }));
}

async function jobsOf(stores: Awaited<ReturnType<typeof fixture>>) {
	return stores.db.read((manager) =>
		manager.find(KitSessionMessageJobsEntity, { select: { session_id: true, trigger_type: true, status: true } }),
	);
}

describe("会话消息正文补同步定时任务", () => {
	it("调试会话不取，两名员工的不一致主会话都入队", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_a", subjectId: "member_a", aligned: false, eventId: "evt_old" });
		await seedSession(stores, { sessionId: "sess_b", subjectId: "member_b", aligned: false, eventId: "evt_old" });
		await seedSession(stores, {
			sessionId: "sess_debug",
			purpose: "admin_debug",
			aligned: false,
			eventId: "evt_old",
		});
		stores.tails.set("sess_a", listed("evt_new"));
		stores.tails.set("sess_b", listed("evt_new"));
		await stores.service().runWindow();
		const jobs = await jobsOf(stores);
		expect(jobs.map((row) => row.session_id).sort()).toEqual(["sess_a", "sess_b"]);
		expect(jobs.every((row) => row.trigger_type === "reconcile")).toBe(true);
		expect(stores.wakes()).toBe(2);
	});

	it("编号相同但校验失败要入队；session_status=running 即使 completed 也算未定稿", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_bad", aligned: false, eventId: "evt_1", epoch: "stale" });
		await stores.messages.upsert([stored("sess_bad", "evt_1")]);
		await seedSession(stores, { sessionId: "sess_run" });
		stores.tails.set("sess_run", {
			...listed("evt_status"),
			type: "session_status",
			status: "completed",
			content: [{ type: "data", data: { session_status: "running" } }],
		});
		await stores.service().runWindow();
		expect((await jobsOf(stores)).map((row) => row.session_id)).toEqual(["sess_bad"]);
		expect((await pendingOf(stores, "sess_run"))?.reason).toBe("unsettled");
	});

	it("not_found 跳过；结构失败码跳过；provider_error 写入名单", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_missing" });
		stores.tails.set("sess_missing", new KitError("not_found", "会话不存在"));
		await seedSession(stores, { sessionId: "sess_skip" });
		await stores.jobs.accept({
			webhookId: "wh_skip",
			sessionId: "sess_skip",
			triggerType: "history.read",
			now: recentAt,
		});
		const claimed = await stores.jobs.claim(recentAt, "2026-12-23T13:00:00.000Z");
		await stores.jobs.finish(claimed!.job_id, claimed!.generation, "failed", "oversized_message", recentAt);
		await seedSession(stores, { sessionId: "sess_retry" });
		stores.tails.set("sess_retry", new KitError("provider_error", "列出会话消息失败，请稍后重试", { retryable: true }));
		await stores.service().runWindow();
		expect(await pendingOf(stores, "sess_missing")).toBeNull();
		expect(await pendingOf(stores, "sess_skip")).toBeNull();
		expect((await pendingOf(stores, "sess_retry"))?.reason).toBe("check_failed");
		const skipped = await stores.db.read((manager) =>
			manager.findOneBy(KitSessionReconcileCheckedEntity, { session_id: "sess_skip" }),
		);
		expect(skipped?.window_started_at).toBe(windowStart);
	});

	it("page_limit 和上游明确拒绝夜里跳过；可重试失败隔夜再核", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_page", aligned: false, eventId: "evt_old" });
		await stores.jobs.accept({
			webhookId: "wh_page",
			sessionId: "sess_page",
			triggerType: "history.read",
			now: recentAt,
		});
		const pageJob = await stores.jobs.claim(recentAt, "2026-12-23T13:00:00.000Z");
		await stores.jobs.finish(pageJob!.job_id, pageJob!.generation, "failed", "page_limit", recentAt);
		await seedSession(stores, { sessionId: "sess_reject", aligned: false, eventId: "evt_old" });
		await stores.jobs.accept({
			webhookId: "wh_reject",
			sessionId: "sess_reject",
			triggerType: "history.read",
			now: recentAt,
		});
		const rejectJob = await stores.jobs.claim(recentAt, "2026-12-23T13:00:00.000Z");
		await stores.jobs.finish(rejectJob!.job_id, rejectJob!.generation, "failed", "provider_rejected", recentAt);
		await seedSession(stores, { sessionId: "sess_retry", aligned: false, eventId: "evt_old" });
		stores.tails.set("sess_retry", listed("evt_new"));
		await stores.jobs.accept({
			webhookId: "wh_retry",
			sessionId: "sess_retry",
			triggerType: "history.read",
			now: recentAt,
		});
		const retryJob = await stores.jobs.claim(recentAt, "2026-12-23T13:00:00.000Z");
		await stores.jobs.finish(retryJob!.job_id, retryJob!.generation, "failed", "provider_error", recentAt);
		await stores.service().runWindow();
		expect(await pendingOf(stores, "sess_page")).toBeNull();
		expect(await pendingOf(stores, "sess_reject")).toBeNull();
		expect(
			(await jobsOf(stores)).filter((row) => row.trigger_type === "reconcile").map((row) => row.session_id),
		).toEqual(["sess_retry"]);
	});

	it("末条超时和副本超时写入名单", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_tail" });
		await seedSession(stores, { sessionId: "sess_replica" });
		const service = stores.service({
			tailTimeoutMs: 20,
			replicaTimeoutMs: 20,
			gateway: {
				listMessageTail: async (sessionId) => {
					if (sessionId === "sess_tail") await new Promise(() => undefined);
					return listed("evt_1");
				},
			},
			messages: {
				...stores.messages,
				matchesReplica: async (sessionId, expected) => {
					if (sessionId === "sess_replica") await new Promise(() => undefined);
					return stores.messages.matchesReplica(sessionId, expected);
				},
			},
		});
		await service.runWindow();
		expect((await pendingOf(stores, "sess_tail"))?.reason).toBe("check_failed");
		expect((await pendingOf(stores, "sess_replica"))?.reason).toBe("check_failed");
	});

	it("一致后删名单，已核集合仍保留；离开名单且编号已被第四类游标越过时改成 gap", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_keep", lastEventAt: oldAt });
		await stores.db.write((manager) =>
			manager.insert(KitSessionReconcilePendingEntity, {
				session_id: "sess_keep",
				reason: "syncing",
				noted_at: oldAt,
				checked_at: oldAt,
				stay_nights: 1,
			}),
		);
		await stores.service().runWindow();
		expect(await pendingOf(stores, "sess_keep")).toBeNull();
		expect(
			await stores.db.read((manager) =>
				manager.findOneBy(KitSessionReconcileCheckedEntity, { session_id: "sess_keep" }),
			),
		).toBeTruthy();

		await seedSession(stores, { sessionId: "sess_gap", lastEventAt: oldAt });
		await stores.db.write(async (manager) => {
			await manager.insert(KitSessionReconcilePendingEntity, {
				session_id: "sess_gap",
				reason: "syncing",
				noted_at: oldAt,
				checked_at: oldAt,
				stay_nights: 1,
			});
			await manager.update(
				KitSessionReconcileProgressEntity,
				{ id: 1 },
				{
					rest_cursor_session_id: "sess_gap",
					window_started_at: "2026-12-22T16:00:00.000Z",
					status: "paused",
					phase: "rest",
				},
			);
		});
		await stores.service().runWindow();
		expect((await pendingOf(stores, "sess_gap"))?.reason).toBe("gap");
	});

	it("空编号且校验值已写下的会话不进第二类；后一段仍能取到编号更小的会话", async () => {
		const stores = await fixture();
		await seedSession(stores, {
			sessionId: "sess_empty",
			eventId: "",
			epoch: "rev",
			aligned: false,
			lastEventAt: oldAt,
		});
		await seedSession(stores, {
			sessionId: "sess_z",
			eventId: null,
			epoch: null,
			aligned: false,
			lastEventAt: recentAt,
		});
		await seedSession(stores, {
			sessionId: "sess_a",
			eventId: "evt_1",
			epoch: null,
			aligned: false,
			lastEventAt: recentAt,
		});
		stores.tails.set("sess_z", listed("evt_z"));
		stores.tails.set("sess_a", listed("evt_a"));
		await stores.service({ config: { ...config, concurrency: 1 } }).runWindow();
		const jobs = (await jobsOf(stores)).map((row) => row.session_id).sort();
		expect(jobs).toEqual(["sess_a", "sess_z"]);
		expect(await pendingOf(stores, "sess_empty")).toBeNull();
	});

	it("超过上限的第一类留到下一夜；已有同步任务不占上限", async () => {
		const stores = await fixture();
		for (const sessionId of ["sess_1", "sess_2", "sess_3"]) {
			await seedSession(stores, { sessionId, aligned: false, eventId: "evt_old" });
			stores.tails.set(sessionId, listed("evt_new"));
			await stores.db.write((manager) =>
				manager.insert(KitSessionReconcilePendingEntity, {
					session_id: sessionId,
					reason: "unscanned",
					noted_at: oldAt,
					checked_at: null,
					stay_nights: 1,
				}),
			);
		}
		await stores.jobs.accept({
			webhookId: "wh_busy",
			sessionId: "sess_1",
			triggerType: "history.read",
			now: recentAt,
		});
		await stores.service({ pendingNightLimit: 1, config: { ...config, concurrency: 1 } }).runWindow();
		expect((await pendingOf(stores, "sess_1"))?.reason).toBe("syncing");
		const progress = await progressOf(stores);
		expect(progress?.pending_checked_count).toBe(1);
		const reasons = await Promise.all(["sess_2", "sess_3"].map(async (id) => (await pendingOf(stores, id))?.reason));
		expect(reasons.filter((reason) => reason === "unscanned").length).toBeGreaterThan(0);
	});

	it("窗口内重启从记下的类别继续，已核会话不再打云上末条", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_1", aligned: false, eventId: "evt_old" });
		await seedSession(stores, { sessionId: "sess_2", aligned: false, eventId: "evt_old" });
		stores.tails.set("sess_1", listed("evt_new"));
		stores.tails.set("sess_2", listed("evt_new"));
		let tails = 0;
		const first = stores.service({
			config: { ...config, concurrency: 1 },
			gateway: {
				listMessageTail: async () => {
					tails += 1;
					if (tails === 1) first.stop();
					return listed("evt_new");
				},
			},
		});
		await first.runWindow();
		const progress = await progressOf(stores);
		expect(progress?.status).toBe("running");
		const second = stores.service({
			config: { ...config, concurrency: 1 },
			gateway: {
				listMessageTail: async () => {
					tails += 1;
					return listed("evt_new");
				},
			},
		});
		await second.runWindow();
		expect(tails).toBe(2);
		expect((await jobsOf(stores)).map((row) => row.session_id).sort()).toEqual(["sess_1", "sess_2"]);
	});

	it("到结束时刻暂停；错过整窗不补跑；到 REST_AT 先做完当前批再继续核未同步会话", async () => {
		const stores = await fixture(new Date("2026-12-23T21:59:00.000Z"));
		await seedSession(stores, { sessionId: "sess_late", aligned: false, eventId: "evt_old" });
		stores.tails.set("sess_late", listed("evt_new"));
		const untilService = stores.service({
			sleep: async () => {
				stores.setNow(new Date("2026-12-23T22:00:00.000Z"));
			},
			jobs: {
				...stores.jobs,
				activeCount: async () => 100,
			},
		});
		await untilService.runWindow();
		expect((await progressOf(stores))?.status).toBe("paused");

		const missed = await fixture(new Date("2026-12-23T23:00:00.000Z"));
		await seedSession(missed, { sessionId: "sess_miss", aligned: false, eventId: "evt_old" });
		await missed.service().runWindow();
		expect(await progressOf(missed)).toBeNull();

		const rest = await fixture(new Date("2026-12-23T19:59:00.000Z"));
		await seedSession(rest, { sessionId: "sess_r1", eventId: null, epoch: null, aligned: false });
		await seedSession(rest, { sessionId: "sess_r2", eventId: null, epoch: null, aligned: false });
		rest.tails.set("sess_r1", listed("evt_new"));
		rest.tails.set("sess_r2", listed("evt_new"));
		let seen = 0;
		await rest
			.service({
				config: { ...config, concurrency: 1 },
				gateway: {
					listMessageTail: async (sessionId) => {
						seen += 1;
						if (seen === 1) rest.setNow(new Date("2026-12-23T20:00:00.000Z"));
						return listed(`evt_${sessionId}`);
					},
				},
			})
			.runWindow();
		expect(seen).toBe(2);
		expect((await jobsOf(rest)).map((row) => row.session_id).sort()).toEqual(["sess_r1", "sess_r2"]);
		expect(await pendingOf(rest, "sess_r2")).toMatchObject({ reason: "syncing" });
		expect((await progressOf(rest))?.status).toBe("done");
	});

	it("窗口内整轮失败后继续核对本夜剩余会话", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_retry_window", aligned: false, eventId: "evt_old" });
		stores.tails.set("sess_retry_window", listed("evt_new"));
		let calls = 0;
		await stores
			.service({
				jobs: {
					...stores.jobs,
					activeCount: async () => {
						calls += 1;
						if (calls === 1) throw new Error("queue probe failed");
						return stores.jobs.activeCount();
					},
				},
			})
			.runWindow();
		expect(calls).toBeGreaterThan(1);
		expect((await jobsOf(stores)).map((row) => row.session_id)).toEqual(["sess_retry_window"]);
		expect((await progressOf(stores))?.status).toBe("done");
	});

	it("同步成功后清掉名单行", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_ok" });
		await stores.db.write((manager) =>
			manager.insert(KitSessionReconcilePendingEntity, {
				session_id: "sess_ok",
				reason: "syncing",
				noted_at: recentAt,
				checked_at: recentAt,
				stay_nights: 1,
			}),
		);
		await stores.service().releasePending("sess_ok");
		expect(await pendingOf(stores, "sess_ok")).toBeNull();
	});

	it("限流后重试成功仍入队", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_limit", aligned: false, eventId: "evt_old" });
		let calls = 0;
		await stores
			.service({
				gateway: {
					listMessageTail: async () => {
						calls += 1;
						if (calls === 1)
							throw new KitError("rate_limited", "列出会话消息过于频繁，请稍后重试", { retryable: true });
						return listed("evt_new");
					},
				},
			})
			.runWindow();
		expect(calls).toBe(2);
		expect((await jobsOf(stores)).map((row) => row.session_id)).toEqual(["sess_limit"]);
	});

	it("同步队列达到水位时暂停取新会话，回落后继续", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_queue", aligned: false, eventId: "evt_old" });
		stores.tails.set("sess_queue", listed("evt_new"));
		let busy = true;
		await stores
			.service({
				queuePauseAt: 1,
				queueResumeBelow: 1,
				sleep: async () => {
					busy = false;
				},
				jobs: {
					...stores.jobs,
					activeCount: async () => (busy ? 1 : 0),
				},
			})
			.runWindow();
		expect((await jobsOf(stores)).map((row) => row.session_id)).toEqual(["sess_queue"]);
	});

	it("同一原因连续停留满 7 夜后离开名单", async () => {
		const stores = await fixture();
		await seedSession(stores, {
			sessionId: "sess_stay",
			status: "running",
			lastEventAt: "2026-12-23T16:20:00.000Z",
		});
		await stores.db.write((manager) =>
			manager.insert(KitSessionReconcilePendingEntity, {
				session_id: "sess_stay",
				reason: "running",
				noted_at: oldAt,
				checked_at: "2026-12-22T16:30:00.000Z",
				stay_nights: 6,
			}),
		);
		await stores.service().runWindow();
		expect(await pendingOf(stores, "sess_stay")).toBeNull();
	});

	it("末条超时后迟到失败不会变成未处理拒绝", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_late" });
		const seen: unknown[] = [];
		const onUnhandled = (reason: unknown) => {
			seen.push(reason);
		};
		process.on("unhandledRejection", onUnhandled);
		try {
			await stores
				.service({
					tailTimeoutMs: 20,
					gateway: {
						listMessageTail: async () => {
							await new Promise((resolve) => setTimeout(resolve, 50));
							throw new Error("late tail");
						},
					},
				})
				.runWindow();
			await new Promise((resolve) => setTimeout(resolve, 80));
			expect((await pendingOf(stores, "sess_late"))?.reason).toBe("check_failed");
			expect(seen).toEqual([]);
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
	});

	it("打开历史完成同步后，夜间核对不再入队，原游标仍可续页", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_hist", aligned: false, eventId: null, epoch: null });
		let releaseTail: () => void = () => undefined;
		const held = new Promise<void>((resolve) => {
			releaseTail = resolve;
		});
		let tailWaiting = false;
		const run = stores
			.service({
				gateway: {
					listMessageTail: async () => {
						tailWaiting = true;
						await held;
						return listed("evt_2");
					},
				},
			})
			.runWindow();
		for (let i = 0; i < 50 && !tailWaiting; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
		await stores.messages.upsert([
			{ ...stored("sess_hist", "evt_1"), ordinal: 0 },
			{ ...stored("sess_hist", "evt_2"), ordinal: 1 },
		]);
		const epoch = await stores.messages.rememberReplica("sess_hist", ["evt_1", "evt_2"]);
		await stores.db.write((manager) =>
			manager.update(
				KitSessionsEntity,
				{ session_id: "sess_hist" },
				{ messages_synced_event_id: "evt_2", messages_synced_epoch: epoch },
			),
		);
		const history = createSessionHistory({
			attempts: 1,
			jobs: stores.jobs,
			messages: stores.messages,
			sync: { syncInline: async () => undefined },
			replica: async (sessionId) => {
				const row = await stores.db.read((manager) => manager.findOneBy(KitSessionsEntity, { session_id: sessionId }));
				return row
					? {
							status: row.status,
							lastEventAt: row.last_event_at,
							idleEpoch: null,
							messagesSyncedEpoch: row.messages_synced_epoch,
							messagesSyncedEventId: row.messages_synced_event_id,
						}
					: null;
			},
			tail: async () => ({ id: "evt_2", settled: true }),
			providerEvents: async () => {
				throw new Error("不应读云上整页");
			},
		});
		const first = await history.events("sess_hist", { limit: 1 });
		expect(first.events.map((item) => item.event_id)).toEqual(["evt_1"]);
		expect(first.next_page_token).toBeTruthy();
		releaseTail();
		await run;
		expect((await jobsOf(stores)).filter((row) => row.trigger_type === "reconcile")).toEqual([]);
		const second = await history.events("sess_hist", { limit: 1, pageToken: first.next_page_token! });
		expect(second.events.map((item) => item.event_id)).toEqual(["evt_2"]);
	});

	it("批内失败会等其余核对结束再重试，完成后计数和队列不再变化", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_a", aligned: false, eventId: "evt_old" });
		await seedSession(stores, { sessionId: "sess_b", aligned: false, eventId: "evt_old" });
		stores.tails.set("sess_a", listed("evt_new"));
		stores.tails.set("sess_b", listed("evt_new"));
		let releaseA: () => void = () => undefined;
		const heldA = new Promise<void>((resolve) => {
			releaseA = resolve;
		});
		let aWaiting = false;
		let inflightB = 0;
		const run = stores
			.service({
				jobs: {
					...stores.jobs,
					inflight: async (sessionId) => {
						if (sessionId === "sess_b") {
							inflightB += 1;
							if (inflightB === 1) throw new Error("inflight probe failed");
						}
						return stores.jobs.inflight(sessionId);
					},
				},
				gateway: {
					listMessageTail: async (sessionId) => {
						if (sessionId === "sess_a") {
							aWaiting = true;
							await heldA;
						}
						return listed("evt_new");
					},
				},
			})
			.runWindow();
		for (let i = 0; i < 50 && (!aWaiting || inflightB < 1); i += 1)
			await new Promise((resolve) => setTimeout(resolve, 10));
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect((await progressOf(stores))?.status).not.toBe("done");
		releaseA();
		await run;
		const progress = await progressOf(stores);
		expect(progress?.status).toBe("done");
		const checked = progress?.checked_count;
		const queued = progress?.queued_count;
		const claimed = await stores.jobs.claimSession("sess_a", "2026-12-23T16:30:00.000Z", "2026-12-23T18:00:00.000Z");
		expect(claimed?.session_id).toBe("sess_a");
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect((await progressOf(stores))?.checked_count).toBe(checked);
		expect((await progressOf(stores))?.queued_count).toBe(queued);
		const jobs = (await jobsOf(stores)).filter((row) => row.session_id === "sess_a");
		expect(jobs).toHaveLength(1);
	});

	it("空会话副本读取超时后记待再核，并继续处理后续会话", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_empty", eventId: "", epoch: "rev", aligned: false });
		await seedSession(stores, { sessionId: "sess_next", aligned: false, eventId: "evt_old" });
		stores.tails.set("sess_next", listed("evt_new"));
		await stores
			.service({
				replicaTimeoutMs: 20,
				config: { ...config, concurrency: 1 },
				messages: {
					...stores.messages,
					page: async (sessionId, limit) => {
						if (sessionId === "sess_empty") await new Promise(() => undefined);
						return stores.messages.page(sessionId, limit);
					},
				},
			})
			.runWindow();
		expect((await pendingOf(stores, "sess_empty"))?.reason).toBe("check_failed");
		expect((await jobsOf(stores)).map((row) => row.session_id)).toEqual(["sess_next"]);
		expect((await progressOf(stores))?.status).toBe("done");
	});

	it("切段后未同步会话和旧副本会话都有进展", async () => {
		const stores = await fixture(new Date("2026-12-23T19:59:59.000Z"));
		for (const sessionId of ["sess_d1", "sess_d2", "sess_d3", "sess_d4"]) {
			await seedSession(stores, { sessionId, eventId: null, epoch: null, aligned: false });
			stores.tails.set(sessionId, listed("evt_new"));
		}
		await seedSession(stores, { sessionId: "sess_old", lastEventAt: oldAt });
		const seen = new Set<string>();
		await stores
			.service({
				config: { ...config, concurrency: 1 },
				gateway: {
					listMessageTail: async (sessionId) => {
						seen.add(sessionId);
						if (seen.size === 1) stores.setNow(new Date("2026-12-23T20:00:00.000Z"));
						if (seen.size >= 4) stores.setNow(new Date("2026-12-23T22:00:00.000Z"));
						return sessionId === "sess_old" ? listed("evt_1") : listed("evt_new");
					},
				},
			})
			.runWindow();
		expect(seen.has("sess_old")).toBe(true);
		expect([...seen].some((sessionId) => sessionId.startsWith("sess_d"))).toBe(true);
	});

	it("窗口结束后补录可被停止，且不收窗口后新建的会话", async () => {
		const stores = await fixture(new Date("2026-12-23T21:59:00.000Z"));
		for (const sessionId of ["sess_u1", "sess_u2", "sess_u3"]) {
			await seedSession(stores, { sessionId, eventId: null, epoch: null, aligned: false });
			stores.tails.set(sessionId, listed("evt_new"));
		}
		const service = stores.service({
			config: { ...config, concurrency: 1 },
			gateway: {
				listMessageTail: async (sessionId) => {
					stores.setNow(new Date("2026-12-23T22:00:00.000Z"));
					return listed(`evt_${sessionId}`);
				},
			},
		});
		const run = service.runWindow();
		for (let i = 0; i < 80; i += 1) {
			const pending = await pendingOf(stores, "sess_u2");
			if (pending?.reason === "unscanned" || (await progressOf(stores))?.status === "paused") break;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		service.stop();
		await seedSession(stores, {
			sessionId: "sess_new",
			eventId: null,
			epoch: null,
			aligned: false,
			createdAt: "2026-12-23T22:01:00.000Z",
			lastEventAt: "2026-12-23T22:01:00.000Z",
		});
		await run;
		expect(await pendingOf(stores, "sess_new")).toBeNull();
		expect((await progressOf(stores))?.status).toBe("paused");
	});

	it("删除会话索引时一并清掉待核名单", async () => {
		const stores = await fixture();
		await seedSession(stores, { sessionId: "sess_del" });
		await stores.db.write((manager) =>
			manager.insert(KitSessionReconcilePendingEntity, {
				session_id: "sess_del",
				reason: "check_failed",
				noted_at: recentAt,
				checked_at: recentAt,
				stay_nights: 1,
			}),
		);
		const index = new SessionIndexService(stores.db, new AgentAccessService(stores.db, { agentAccessMode: "prepare" }));
		await index.remove("sess_del");
		expect(await pendingOf(stores, "sess_del")).toBeNull();

		await seedSession(stores, { sessionId: "sess_gone" });
		await stores.db.write((manager) =>
			manager.insert(KitSessionReconcilePendingEntity, {
				session_id: "sess_gone",
				reason: "check_failed",
				noted_at: recentAt,
				checked_at: recentAt,
				stay_nights: 1,
			}),
		);
		await new SessionUsageSnapshotService(stores.db).markDeleted("sess_gone", { remoteMissing: true });
		expect(await pendingOf(stores, "sess_gone")).toBeNull();
	});
});
