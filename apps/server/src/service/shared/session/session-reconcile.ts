import { randomUUID } from "node:crypto";
import { KitError } from "@openagentkit/sdk/protocol";
import type { SessionReconcileConfig } from "../../../config.ts";
import { listedMessageSettled } from "../../../gateway/session-messages.ts";
import type { ProviderGateway } from "../../../gateway/types.ts";
import type { StoreDatabase } from "../../../store/database.ts";
import { reconcileWindow } from "../../../utils/session-reconcile-window.ts";
import { inspectReplicaAlignment } from "../../../utils/session-replica-align.ts";
import {
	type DirtySegment,
	type RecentSegment,
	type ReconcilePhase,
	type ReconcileProgress,
	SessionReconcileQuery,
} from "./session-reconcile-query.ts";

const TAIL_TIMEOUT_MS = 10_000;
const REPLICA_TIMEOUT_MS = 30_000;
const RATE_LIMIT_WAIT_MS = 30_000;
const WINDOW_RETRY_MS = 1_000;
const QUEUE_PAUSE_AT = 100;
const QUEUE_RESUME_BELOW = 50;
const PENDING_NIGHT_LIMIT = 2_000;
const STAY_NIGHT_LIMIT = 7;
const ACTIVE_MS = 30 * 60 * 1000;
const SKIP_CODES = new Set(["oversized_message", "page_limit", "cursor_repeat", "provider_rejected"]);
const STAY_REASONS = new Set(["running", "requires_action", "unsettled", "check_failed"]);
const DIRTY_SEGMENTS: DirtySegment[] = ["event_id_null", "epoch_null", "epoch_empty"];
const RECENT_SEGMENTS: RecentSegment[] = ["last_event_at", "created_at"];

type PendingReason = "running" | "requires_action" | "unsettled" | "check_failed" | "syncing" | "unscanned" | "gap";
type Window = ReturnType<typeof reconcileWindow>;
type Batch = { ids: string[]; done: boolean; lastId: string | null; fromPending: boolean };

export interface SessionReconcileOptions {
	db: StoreDatabase;
	jobs: {
		inflight(sessionId: string): Promise<"queued" | "running" | null>;
		latestUnmerged(sessionId: string): Promise<{ status: string; error_code: string | null } | undefined>;
		activeCount(): Promise<number>;
		accept(input: { webhookId: string; sessionId: string; triggerType: string; now: string }): Promise<unknown>;
	};
	messages: {
		page(sessionId: string, limit: number): Promise<unknown[]>;
		matchesReplica(sessionId: string, expected?: string): Promise<boolean>;
	};
	gateway: Pick<ProviderGateway, "listMessageTail">;
	config: SessionReconcileConfig;
	wake(): void;
	now?: () => Date;
	sleep?: (ms: number) => Promise<void>;
	tailTimeoutMs?: number;
	replicaTimeoutMs?: number;
	rateLimitWaitMs?: number;
	pendingNightLimit?: number;
	queuePauseAt?: number;
	queueResumeBelow?: number;
}

function sleep(ms: number) {
	return new Promise<void>((resolve) => {
		setTimeout(resolve, ms);
	});
}

async function withTimeout<T>(ms: number, work: () => Promise<T>) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const pending = work();
	// 超时先返回后，原任务稍后失败也不能变成未处理拒绝。
	void pending.catch(() => undefined);
	try {
		return await Promise.race([
			pending,
			new Promise<T>((_, reject) => {
				timer = setTimeout(() => reject(new Error("timeout")), ms);
			}),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

function isRateLimited(error: unknown) {
	return error instanceof KitError && (error.code === "rate_limited" || error.status === 429);
}

/** 会话消息正文补同步定时任务。只判断并入队，正文仍由现有同步任务写入。 */
export class SessionReconcileService {
	private stopped = false;
	private queuePaused = false;
	private rescanned = false;
	private preferRest = true;
	private readonly query: SessionReconcileQuery;
	private readonly now: () => Date;
	private readonly sleep: (ms: number) => Promise<void>;
	private readonly tailTimeoutMs: number;
	private readonly replicaTimeoutMs: number;
	private readonly rateLimitWaitMs: number;
	private readonly pendingNightLimit: number;
	private readonly queuePauseAt: number;
	private readonly queueResumeBelow: number;

	constructor(private readonly options: SessionReconcileOptions) {
		this.query = new SessionReconcileQuery(options.db);
		this.now = () => options.now?.() ?? new Date();
		this.sleep = options.sleep ?? sleep;
		this.tailTimeoutMs = options.tailTimeoutMs ?? TAIL_TIMEOUT_MS;
		this.replicaTimeoutMs = options.replicaTimeoutMs ?? REPLICA_TIMEOUT_MS;
		this.rateLimitWaitMs = options.rateLimitWaitMs ?? RATE_LIMIT_WAIT_MS;
		this.pendingNightLimit = options.pendingNightLimit ?? PENDING_NIGHT_LIMIT;
		this.queuePauseAt = options.queuePauseAt ?? QUEUE_PAUSE_AT;
		this.queueResumeBelow = options.queueResumeBelow ?? QUEUE_RESUME_BELOW;
	}

	stop() {
		this.stopped = true;
	}

	async releasePending(sessionId: string) {
		const pending = await this.query.readPending(sessionId);
		if (!pending) return;
		const progress = await this.query.ensureProgress();
		await this.leavePending(sessionId, progress, reconcileWindow(this.now(), this.options.config).recentSince);
	}

	async runWindow() {
		this.stopped = false;
		this.queuePaused = false;
		this.preferRest = true;
		if (!reconcileWindow(this.now(), this.options.config).inWindow) return;
		while (!this.stopped) {
			if (!(await this.runWindowOnce())) return;
		}
	}

	/** 跑完本夜或窗口结束时返回 false；整轮失败且仍在窗口内时返回 true，由外层续跑。 */
	private async runWindowOnce() {
		const window = reconcileWindow(this.now(), this.options.config);
		if (!window.inWindow) return false;
		try {
			await this.scanWindow(window.windowStartedAt);
			return false;
		} catch (error) {
			await this.pauseAfterError(error);
			return this.shouldRetryWindow();
		}
	}

	private async scanWindow(windowStartedAt: string) {
		let progress = await this.query.ensureProgress();
		if (progress.window_started_at === windowStartedAt && progress.status === "done") return;
		progress = await this.beginOrResume(progress, windowStartedAt);
		this.rescanned = progress.phase === "rest";
		while (!this.stopped) {
			const next = await this.stepWindow(progress);
			if (!next) return;
			progress = next;
		}
	}

	private async pauseAfterError(error: unknown) {
		await this.query
			.updateProgress({
				last_error: (error instanceof Error ? error.message : "核对失败").slice(0, 200),
				status: "paused",
			})
			.catch(() => undefined);
	}

	private async shouldRetryWindow() {
		if (this.stopped) return false;
		if (!reconcileWindow(this.now(), this.options.config).inWindow) return false;
		await this.sleep(WINDOW_RETRY_MS);
		return true;
	}

	private async stepWindow(progress: ReconcileProgress) {
		const current = await this.waitForTurn();
		progress = (await this.query.readProgress()) ?? progress;
		if (!current.inWindow) {
			await this.finishUntil(progress, current);
			return null;
		}
		if (this.stopped) return null;
		if (!progress.phase) progress = await this.setPhase(progress, "pending");
		if (this.inRestSlice(current) && progress.phase !== "rest") {
			const mixed = await this.stepRestSlice(progress, current);
			return mixed ?? this.advanceEmpty(progress);
		}
		const batch = await this.nextBatch(progress, current);
		if (batch.ids.length === 0) {
			if (progress.phase === "rest" && batch.done) {
				await this.markDone(progress);
				return null;
			}
			return this.advanceEmpty(progress);
		}
		await this.processBatch(batch, progress, current);
		return this.afterBatch(progress, batch);
	}

	private async waitForTurn() {
		while (!this.stopped) {
			const current = reconcileWindow(this.now(), this.options.config);
			if (!current.inWindow) return current;
			if (await this.queueBusy()) {
				await this.sleep(1_000);
				continue;
			}
			return current;
		}
		return reconcileWindow(this.now(), this.options.config);
	}

	private async waitForQueue() {
		while (!this.stopped) {
			const current = reconcileWindow(this.now(), this.options.config);
			if (!current.inWindow) return current;
			if (await this.queueBusy()) {
				await this.sleep(1_000);
				continue;
			}
			return current;
		}
		return reconcileWindow(this.now(), this.options.config);
	}

	private async queueBusy() {
		const active = await this.options.jobs.activeCount();
		if (this.queuePaused) {
			if (active < this.queueResumeBelow) {
				this.queuePaused = false;
				return false;
			}
			return true;
		}
		if (active >= this.queuePauseAt) {
			this.queuePaused = true;
			return true;
		}
		return false;
	}

	private async processBatch(batch: Batch, progress: ReconcileProgress, window: Window) {
		const limited = await this.checkBatch(batch.ids, progress, window, batch.fromPending);
		if (limited.length === 0) return;
		await this.sleep(this.rateLimitWaitMs);
		await this.checkBatch(limited, progress, window, batch.fromPending, true);
	}

	private async checkBatch(
		ids: string[],
		progress: ReconcileProgress,
		window: Window,
		fromPending: boolean,
		retried = false,
	) {
		const limited: string[] = [];
		let cursor = 0;
		const workers = Array.from({ length: Math.min(this.options.config.concurrency, ids.length) }, async () => {
			while (cursor < ids.length) {
				const sessionId = ids[cursor++]!;
				const result = await this.checkOne(sessionId, progress, window, fromPending, retried);
				if (result === "rate_limited") limited.push(sessionId);
			}
		});
		const settled = await Promise.allSettled(workers);
		const failed = settled.find((result) => result.status === "rejected");
		if (failed && failed.status === "rejected") throw failed.reason;
		return retried ? [] : limited;
	}

	private async checkOne(
		sessionId: string,
		progress: ReconcileProgress,
		window: Window,
		fromPending: boolean,
		retried: boolean,
	): Promise<"done" | "rate_limited"> {
		if (await this.query.alreadyChecked(sessionId, window.windowStartedAt)) return "done";
		const session = await this.query.readSession(sessionId);
		if (await this.shouldSkip(sessionId, session)) {
			await this.skip(sessionId, progress, window, fromPending);
			return "done";
		}
		if (await this.options.jobs.inflight(sessionId)) {
			await this.keepPending(sessionId, "syncing", progress, window, fromPending, false);
			await this.query.markChecked(sessionId, window.windowStartedAt);
			return "done";
		}
		const hold = this.holdReason(session!);
		if (hold) {
			await this.keepPending(sessionId, hold, progress, window, fromPending, true);
			await this.query.markChecked(sessionId, window.windowStartedAt);
			return "done";
		}
		try {
			await this.applyMatch(sessionId, progress, window, fromPending);
			return "done";
		} catch (error) {
			return this.handleCheckError(error, sessionId, progress, window, fromPending, retried);
		}
	}

	private async shouldSkip(sessionId: string, session: Awaited<ReturnType<SessionReconcileQuery["readSession"]>>) {
		if (session?.purpose !== "experience" || (await this.query.deleting(sessionId))) return true;
		const latest = await this.options.jobs.latestUnmerged(sessionId);
		return latest?.status === "failed" && Boolean(latest.error_code && SKIP_CODES.has(latest.error_code));
	}

	private holdReason(session: NonNullable<Awaited<ReturnType<SessionReconcileQuery["readSession"]>>>) {
		const activeAt = session.last_event_at ?? session.created_at;
		if (Date.parse(activeAt) < this.now().getTime() - ACTIVE_MS) return null;
		if (session.status === "running" || session.status === "rescheduling") return "running" as const;
		if (session.status === "requires_action") return "requires_action" as const;
		return null;
	}

	private async applyMatch(sessionId: string, progress: ReconcileProgress, window: Window, fromPending: boolean) {
		const tail = await withTimeout(this.tailTimeoutMs, () =>
			this.options.gateway.listMessageTail(sessionId, { signal: AbortSignal.timeout(this.tailTimeoutMs) }),
		);
		const mapped = tail ? { id: tail.id, settled: listedMessageSettled(tail) } : null;
		const latest = await this.query.readSession(sessionId);
		if (await this.shouldSkip(sessionId, latest)) {
			await this.skip(sessionId, progress, window, fromPending);
			return;
		}
		if (await this.options.jobs.inflight(sessionId)) {
			await this.keepPending(sessionId, "syncing", progress, window, fromPending, false);
			await this.query.markChecked(sessionId, window.windowStartedAt);
			return;
		}
		let match: Awaited<ReturnType<SessionReconcileService["inspectLatest"]>>;
		try {
			match = await this.inspectLatest(sessionId, mapped, latest!);
		} catch {
			await this.keepPending(sessionId, "check_failed", progress, window, fromPending, true);
			await this.query.markChecked(sessionId, window.windowStartedAt);
			return;
		}
		if (match.kind === "unsettled") {
			await this.keepPending(sessionId, "unsettled", progress, window, fromPending, true);
		} else if (match.kind === "aligned") {
			await this.leavePending(sessionId, progress, window.recentSince);
			await this.query.bump("checked_count");
			if (fromPending) await this.query.bump("pending_checked_count");
		} else if (await this.enqueueIfStillMismatched(sessionId, mapped, latest!, progress, window, fromPending)) {
			await this.keepPending(sessionId, "syncing", progress, window, fromPending, true);
			await this.query.bump("queued_count");
		}
		await this.query.markChecked(sessionId, window.windowStartedAt);
	}

	private inspectLatest(
		sessionId: string,
		tail: { id: string; settled: boolean } | null,
		session: NonNullable<Awaited<ReturnType<SessionReconcileQuery["readSession"]>>>,
	) {
		return withTimeout(this.replicaTimeoutMs, () =>
			inspectReplicaAlignment({
				sessionId,
				tail,
				savedEventId: session.messages_synced_event_id,
				savedEpoch: session.messages_synced_epoch,
				messages: this.options.messages,
			}),
		);
	}

	/** 云端末条返回后副本可能已被打开历史写完。入队前按最新版本、在途任务和删除状态再判一次。 */
	private async enqueueIfStillMismatched(
		sessionId: string,
		tail: { id: string; settled: boolean } | null,
		session: NonNullable<Awaited<ReturnType<SessionReconcileQuery["readSession"]>>>,
		progress: ReconcileProgress,
		window: Window,
		fromPending: boolean,
	) {
		const latest = await this.query.readSession(sessionId);
		if (await this.shouldSkip(sessionId, latest)) {
			await this.skip(sessionId, progress, window, fromPending);
			return false;
		}
		if (await this.options.jobs.inflight(sessionId)) {
			await this.keepPending(sessionId, "syncing", progress, window, fromPending, false);
			return false;
		}
		const current = latest!;
		const match =
			current.messages_synced_event_id !== session.messages_synced_event_id ||
			current.messages_synced_epoch !== session.messages_synced_epoch
				? await this.inspectLatest(sessionId, tail, current)
				: ({ kind: "mismatch" } as const);
		if (match.kind === "aligned") {
			await this.leavePending(sessionId, progress, window.recentSince);
			await this.query.bump("checked_count");
			if (fromPending) await this.query.bump("pending_checked_count");
			return false;
		}
		if (match.kind === "unsettled") {
			await this.keepPending(sessionId, "unsettled", progress, window, fromPending, true);
			return false;
		}
		await this.options.jobs.accept({
			webhookId: `recon_${randomUUID()}`,
			sessionId,
			triggerType: "reconcile",
			now: this.now().toISOString(),
		});
		this.options.wake();
		return true;
	}

	private async handleCheckError(
		error: unknown,
		sessionId: string,
		progress: ReconcileProgress,
		window: Window,
		fromPending: boolean,
		retried: boolean,
	): Promise<"done" | "rate_limited"> {
		if (error instanceof KitError && error.code === "not_found") {
			await this.skip(sessionId, progress, window, fromPending);
			return "done";
		}
		if (!retried && isRateLimited(error)) return "rate_limited";
		await this.keepPending(sessionId, "check_failed", progress, window, fromPending, true);
		await this.query.markChecked(sessionId, window.windowStartedAt);
		await this.query.updateProgress({
			last_error: (error instanceof Error ? error.message : "核对失败").slice(0, 200),
		});
		return "done";
	}

	private async skip(sessionId: string, progress: ReconcileProgress, window: Window, fromPending: boolean) {
		await this.leavePending(sessionId, progress, window.recentSince);
		await this.query.markChecked(sessionId, window.windowStartedAt);
		await this.query.bump("skipped_count");
		await this.query.bump("checked_count");
		if (fromPending) await this.query.bump("pending_checked_count");
	}

	private async keepPending(
		sessionId: string,
		reason: PendingReason,
		progress: ReconcileProgress,
		window: Window,
		fromPending: boolean,
		countTowardLimit: boolean,
	) {
		const now = this.now().toISOString();
		const existing = await this.query.readPending(sessionId);
		const stay = this.nextStay(existing, reason, window.windowStartedAt);
		if (STAY_REASONS.has(reason) && stay >= STAY_NIGHT_LIMIT) {
			await this.leavePending(sessionId, progress, window.recentSince);
			await this.query.bump("checked_count");
			if (fromPending && countTowardLimit) await this.query.bump("pending_checked_count");
			return;
		}
		await this.query.savePending({
			session_id: sessionId,
			reason,
			noted_at: existing?.noted_at ?? now,
			checked_at: now,
			stay_nights: stay,
		});
		await this.query.bump("pending_count");
		await this.query.bump("checked_count");
		if (fromPending && countTowardLimit) await this.query.bump("pending_checked_count");
	}

	private nextStay(
		existing: { reason: string; checked_at: string | null; stay_nights: number } | null,
		reason: PendingReason,
		windowStartedAt: string,
	) {
		if (!existing) return 1;
		if (!STAY_REASONS.has(reason)) return existing.stay_nights;
		if (existing.reason !== reason) return 1;
		const previousNight = !existing.checked_at || existing.checked_at < windowStartedAt;
		return previousNight ? existing.stay_nights + 1 : existing.stay_nights;
	}

	private async leavePending(sessionId: string, progress: ReconcileProgress, recentSince: string) {
		const existing = await this.query.readPending(sessionId);
		if (!existing) return;
		if (existing.reason !== "gap" && (await this.shouldGap(sessionId, progress, recentSince))) {
			await this.query.updatePendingReason(sessionId, "gap");
			return;
		}
		await this.query.deletePending(sessionId);
	}

	private async shouldGap(sessionId: string, progress: ReconcileProgress, recentSince: string) {
		const cursor = progress.phase === "rest" ? progress.cursor_session_id : progress.rest_cursor_session_id;
		if (!cursor || sessionId > cursor) return false;
		const session = await this.query.readSession(sessionId);
		if (session?.purpose !== "experience" || (await this.query.deleting(sessionId))) return false;
		if (session.messages_synced_event_id == null) return false;
		if (session.messages_synced_epoch == null || session.messages_synced_epoch === "") return false;
		const activeAt = session.last_event_at ?? session.created_at;
		return activeAt < recentSince;
	}

	private inRestSlice(window: Window) {
		return this.now().getTime() >= window.restAt.getTime();
	}

	private async nextBatch(
		progress: ReconcileProgress,
		window: Window,
		limit = this.options.config.concurrency,
	): Promise<Batch> {
		if (progress.phase === "pending" || !progress.phase) {
			if (progress.pending_checked_count >= this.pendingNightLimit) {
				return { ids: [], done: true, lastId: null, fromPending: true };
			}
			const ids = await this.query.listPending(
				window.windowStartedAt,
				Math.min(limit, this.pendingNightLimit - progress.pending_checked_count),
			);
			return { ids, done: ids.length === 0, lastId: ids.at(-1) ?? null, fromPending: true };
		}
		if (progress.phase === "dirty") {
			const ids = await this.query.listDirty(progress, window.windowStartedAt, limit);
			return { ids, done: ids.length === 0, lastId: ids.at(-1) ?? null, fromPending: false };
		}
		if (progress.phase === "recent") {
			const ids = await this.query.listRecent(progress, window.windowStartedAt, window.recentSince, limit);
			return { ids, done: ids.length === 0, lastId: ids.at(-1) ?? null, fromPending: false };
		}
		return this.nextRestBatch(progress, window, limit);
	}

	private async nextRestBatch(progress: ReconcileProgress, window: Window, limit: number): Promise<Batch> {
		const gaps = await this.query.listGaps(window.windowStartedAt, limit);
		if (gaps.length > 0) return { ids: gaps, done: false, lastId: null, fromPending: false };
		const ids = await this.query.listRest(progress, window.windowStartedAt, window.recentSince, limit);
		return { ids, done: ids.length === 0, lastId: ids.at(-1) ?? null, fromPending: false };
	}

	private sliceLimits() {
		const concurrency = this.options.config.concurrency;
		if (concurrency === 1) return { concurrency, restLimit: 1, frontLimit: 1 };
		const restLimit = Math.max(1, Math.floor(concurrency / 2));
		return { concurrency, restLimit, frontLimit: Math.max(1, concurrency - restLimit) };
	}

	private takeSliceTurn(restBatch: Batch, frontBatch: Batch) {
		if (this.options.config.concurrency !== 1) return { restBatch, frontBatch };
		if (this.preferRest && restBatch.ids.length > 0) {
			frontBatch = { ids: [], done: frontBatch.done, lastId: null, fromPending: frontBatch.fromPending };
		} else if (frontBatch.ids.length > 0) {
			restBatch = { ids: [], done: restBatch.done, lastId: null, fromPending: false };
		}
		this.preferRest = !this.preferRest;
		return { restBatch, frontBatch };
	}

	/** 切段后前三类继续推进，同时给其余主会话保留批次配额。两边都空时返回 null。 */
	private async stepRestSlice(progress: ReconcileProgress, window: Window, rescan = false) {
		const { restLimit, frontLimit } = this.sliceLimits();
		const loadedRest = await this.nextRestBatch(progress, window, restLimit);
		const loadedFront = await this.nextBatch(progress, window, frontLimit);
		const frontEmpty = loadedFront.ids.length === 0;
		const { restBatch, frontBatch } = this.takeSliceTurn(loadedRest, loadedFront);
		if (frontBatch.ids.length === 0 && restBatch.ids.length === 0) return null;
		if (restBatch.ids.length > 0) await this.processBatch(restBatch, progress, window);
		if (frontBatch.ids.length > 0) await this.processBatch(frontBatch, progress, window);
		else if (frontEmpty) progress = rescan ? await this.advanceRescan(progress) : await this.advanceEmpty(progress);
		const now = this.now().toISOString();
		const frontCursor =
			progress.phase === "pending" || frontBatch.lastId == null ? progress.cursor_session_id : frontBatch.lastId;
		return this.query.updateProgress({
			cursor_session_id: frontCursor,
			rest_cursor_session_id: restBatch.lastId ?? progress.rest_cursor_session_id,
			heartbeat_at: now,
		});
	}

	private async advanceEmpty(progress: ReconcileProgress) {
		if (progress.phase === "pending" || !progress.phase) {
			return this.setPhase(progress, "dirty", { dirty: "event_id_null", cursor: null });
		}
		if (progress.phase === "dirty") {
			const next =
				DIRTY_SEGMENTS[DIRTY_SEGMENTS.indexOf((progress.cursor_dirty_segment as DirtySegment) || "event_id_null") + 1];
			if (next) return this.setPhase(progress, "dirty", { dirty: next, cursor: null });
			return this.setPhase(progress, "recent", { recent: "last_event_at", cursor: null });
		}
		if (progress.phase === "recent") {
			const next =
				RECENT_SEGMENTS[
					RECENT_SEGMENTS.indexOf((progress.cursor_recent_segment as RecentSegment) || "last_event_at") + 1
				];
			if (next) return this.setPhase(progress, "recent", { recent: next, cursor: null });
			if (!this.rescanned) {
				this.rescanned = true;
				return this.rescanFront(progress);
			}
			return this.setPhase(progress, "rest", { cursor: progress.rest_cursor_session_id });
		}
		return progress;
	}

	private async afterBatch(progress: ReconcileProgress, batch: Batch) {
		const now = this.now().toISOString();
		const cursor = progress.phase === "pending" || batch.lastId == null ? progress.cursor_session_id : batch.lastId;
		return this.query.updateProgress({
			cursor_session_id: cursor,
			...(progress.phase === "rest" ? { rest_cursor_session_id: cursor } : {}),
			heartbeat_at: now,
		});
	}

	private async rescanStep(current: ReconcileProgress, live: Window) {
		if (this.inRestSlice(live)) {
			const mixed = await this.stepRestSlice(current, live, true);
			if (mixed) return mixed;
			return this.recentScanDone(current) ? null : this.advanceRescan(current);
		}
		const batch = await this.nextBatch(current, live);
		if (batch.ids.length === 0) return this.recentScanDone(current) ? null : this.advanceRescan(current);
		await this.processBatch(batch, current, live);
		return this.afterBatch(current, batch);
	}

	private async rescanFront(progress: ReconcileProgress) {
		let current = await this.setPhase(progress, "dirty", { dirty: "event_id_null", cursor: null });
		while (!this.stopped) {
			const live = await this.waitForQueue();
			if (!live.inWindow) return current;
			const next = await this.rescanStep(current, live);
			if (!next) return current;
			current = next;
		}
		return current;
	}

	private recentScanDone(progress: ReconcileProgress) {
		if (progress.phase !== "recent") return false;
		const segment = (progress.cursor_recent_segment as RecentSegment) || "last_event_at";
		return RECENT_SEGMENTS.indexOf(segment) === RECENT_SEGMENTS.length - 1;
	}

	private async advanceRescan(progress: ReconcileProgress) {
		if (progress.phase === "dirty") {
			const next =
				DIRTY_SEGMENTS[DIRTY_SEGMENTS.indexOf((progress.cursor_dirty_segment as DirtySegment) || "event_id_null") + 1];
			if (next) return this.setPhase(progress, "dirty", { dirty: next, cursor: null });
			return this.setPhase(progress, "recent", { recent: "last_event_at", cursor: null });
		}
		if (progress.phase === "recent") {
			const next =
				RECENT_SEGMENTS[
					RECENT_SEGMENTS.indexOf((progress.cursor_recent_segment as RecentSegment) || "last_event_at") + 1
				];
			if (next) return this.setPhase(progress, "recent", { recent: next, cursor: null });
		}
		return progress;
	}

	private dirtySegmentOpen(progress: ReconcileProgress, segment: DirtySegment) {
		if (progress.phase === "recent" || progress.phase === "rest") return false;
		if (progress.phase !== "dirty") return true;
		const current = (progress.cursor_dirty_segment as DirtySegment) || "event_id_null";
		return DIRTY_SEGMENTS.indexOf(segment) >= DIRTY_SEGMENTS.indexOf(current);
	}

	private recentSegmentOpen(progress: ReconcileProgress, segment: RecentSegment) {
		if (progress.phase === "rest") return false;
		if (progress.phase !== "recent") return true;
		const current = (progress.cursor_recent_segment as RecentSegment) || "last_event_at";
		return RECENT_SEGMENTS.indexOf(segment) >= RECENT_SEGMENTS.indexOf(current);
	}

	private async enqueueUnscanned(window: Window, progress: ReconcileProgress) {
		const started = progress.window_started_at ?? window.windowStartedAt;
		const createdBefore = window.until.toISOString();
		const limit = this.options.config.concurrency;
		for (const segment of DIRTY_SEGMENTS) {
			if (!this.dirtySegmentOpen(progress, segment) || this.stopped) continue;
			const cursor =
				progress.phase === "dirty" && progress.cursor_dirty_segment === segment ? progress.cursor_session_id : null;
			await this.writeUnscanned(cursor, (next) =>
				this.query.listDirty(
					{ cursor_dirty_segment: segment, cursor_session_id: next } as ReconcileProgress,
					started,
					limit,
					createdBefore,
				),
			);
		}
		for (const segment of RECENT_SEGMENTS) {
			if (!this.recentSegmentOpen(progress, segment) || this.stopped) continue;
			const cursor =
				progress.phase === "recent" && progress.cursor_recent_segment === segment ? progress.cursor_session_id : null;
			await this.writeUnscanned(cursor, (next) =>
				this.query.listRecent(
					{ cursor_recent_segment: segment, cursor_session_id: next } as ReconcileProgress,
					started,
					window.recentSince,
					limit,
					createdBefore,
				),
			);
		}
	}

	private async writeUnscanned(startCursor: string | null, load: (cursor: string | null) => Promise<string[]>) {
		const now = this.now().toISOString();
		let cursor = startCursor;
		for (;;) {
			if (this.stopped) return;
			const ids = await load(cursor);
			if (ids.length === 0) return;
			for (const sessionId of ids) {
				if (this.stopped) return;
				if (await this.query.readPending(sessionId)) continue;
				await this.query.savePending({
					session_id: sessionId,
					reason: "unscanned",
					noted_at: now,
					checked_at: null,
					stay_nights: 1,
				});
			}
			cursor = ids.at(-1) ?? cursor;
		}
	}

	private async finishUntil(progress: ReconcileProgress, window: Window) {
		if (!this.stopped && progress.phase !== "rest") await this.enqueueUnscanned(window, progress);
		await this.query.updateProgress({
			status: "paused",
			finished_at: null,
			...(progress.phase === "rest" ? { rest_cursor_session_id: progress.cursor_session_id } : {}),
		});
	}

	private async markDone(progress: ReconcileProgress) {
		const now = this.now().toISOString();
		await this.query.updateProgress({
			status: "done",
			phase: progress.phase,
			cursor_session_id: null,
			cursor_dirty_segment: null,
			cursor_recent_segment: null,
			rest_cursor_session_id: null,
			finished_at: now,
			heartbeat_at: now,
		});
	}

	private async beginOrResume(progress: ReconcileProgress, windowStartedAt: string) {
		const now = this.now().toISOString();
		if (
			progress.window_started_at === windowStartedAt &&
			(progress.status === "running" || progress.status === "paused")
		) {
			return this.query.updateProgress({ status: "running" });
		}
		const keepRest = progress.rest_cursor_session_id ?? (progress.phase === "rest" ? progress.cursor_session_id : null);
		await this.query.clearPreviousChecked(windowStartedAt);
		return this.query.updateProgress({
			status: "running",
			phase: "pending",
			cursor_session_id: null,
			cursor_dirty_segment: null,
			cursor_recent_segment: null,
			rest_cursor_session_id: keepRest,
			window_started_at: windowStartedAt,
			checked_count: 0,
			queued_count: 0,
			skipped_count: 0,
			pending_count: 0,
			pending_checked_count: 0,
			heartbeat_at: now,
			started_at: now,
			finished_at: null,
			last_error: null,
		});
	}

	private setPhase(
		progress: ReconcileProgress,
		phase: ReconcilePhase,
		extra: { cursor?: string | null; dirty?: DirtySegment | null; recent?: RecentSegment | null } = {},
	) {
		return this.query.updateProgress({
			phase,
			cursor_session_id: extra.cursor === undefined ? progress.cursor_session_id : extra.cursor,
			cursor_dirty_segment:
				phase === "dirty" ? (extra.dirty ?? progress.cursor_dirty_segment ?? "event_id_null") : null,
			cursor_recent_segment:
				phase === "recent" ? (extra.recent ?? progress.cursor_recent_segment ?? "last_event_at") : null,
		});
	}
}
