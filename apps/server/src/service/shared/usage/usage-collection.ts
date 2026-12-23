import {
	KitError,
	type SessionDetail,
	type SessionEvent,
	SessionStatsSchema,
	SessionUsageSchema,
} from "@openagentkit/sdk/protocol";
import type { GatewaySessionInfo, ProviderGateway } from "../../../gateway/types.ts";
import type { StoreDatabase } from "../../../store/database.ts";
import { nextBeijingMidnight, type UsageCalendar } from "../../../utils/usage-calendar.ts";
import type { SessionUsageSnapshotService } from "./session-usage-snapshot.ts";
import type { UsageAccountingService, UsageLimitSession } from "./usage-accounting.ts";
import { UsageMeterService } from "./usage-meter.ts";
import { UsageRolloutService } from "./usage-rollout.ts";

export interface Collection {
	durationDay?: string;
	observations: Map<string, { tokens: boolean; active_seconds: boolean }>;
	details: Map<string, GatewaySessionInfo>;
	deleted: Set<string>;
	/** 跨成员只读补采的未入账增量：不入账，仅参与共享模版限额的准入合计。 */
	preview: Map<string, { tokenDelta: number; secondsDelta: number; dayTokens?: number; daySeconds?: number }>;
}

/** 采集、实时回调和发送必须共享同一把成员锁。任何远端读取均在数据库事务外。 */
export class UsageCollectionService {
	private readonly meter: UsageMeterService;
	private readonly rollout: UsageRolloutService;
	private readonly locks = new Map<string, Promise<unknown>>();
	private readonly background = new Set<Promise<unknown>>();
	private stopping = false;
	private legacyTimer?: ReturnType<typeof setTimeout>;
	private reconciliationTimer?: ReturnType<typeof setTimeout>;

	constructor(
		private readonly db: StoreDatabase,
		private readonly accounting: UsageAccountingService,
		private readonly snapshots: SessionUsageSnapshotService,
		private readonly gateway: ProviderGateway,
		private readonly now: () => Date,
		private readonly timeoutMs: number,
	) {
		this.meter = new UsageMeterService(db, accounting, gateway, timeoutMs);
		this.rollout = new UsageRolloutService(db);
	}

	calendar(at = this.now()) {
		return this.rollout.calendar(at);
	}

	async start() {
		const calendar = await this.calendar();
		if (calendar.active) {
			// 启动时补查错过的零点和未完成的窗口。
			this.schedule(this.reconcile(calendar.at));
			return;
		}
		// 提前五分钟尝试收齐旧账。零点后执行中的旧任务自动使用新窗口。
		const delay = Math.max(0, Date.parse(calendar.cutover) - this.now().getTime() - 300_000);
		this.legacyTimer = setTimeout(() => this.schedule(this.recover(calendar)), delay);
		this.legacyTimer.unref();
		this.scheduleReconciliation(Date.parse(calendar.cutover));
	}

	private scheduleReconciliation(at: number, retry = false) {
		if (this.stopping) return;
		this.reconciliationTimer = setTimeout(
			() => this.schedule(this.reconcile(this.now(), retry)),
			Math.max(0, at - this.now().getTime()),
		);
		this.reconciliationTimer.unref();
	}

	private async reconcile(at: Date, retry = false) {
		const midnight = Date.parse(nextBeijingMidnight(at));
		let incomplete = true;
		try {
			const calendar = await this.calendar(at);
			incomplete = calendar.active && (await this.recover(calendar));
		} finally {
			// 迟到或读取失败时仅追加一轮复查。按绝对日界安排下一轮，避免任务耗时造成累积偏移。
			const retryAt = this.now().getTime() + 5 * 60_000;
			if (incomplete && !retry && retryAt < midnight) this.scheduleReconciliation(retryAt, true);
			else this.scheduleReconciliation(midnight);
		}
	}

	async drain() {
		await Promise.allSettled([...this.background]);
	}

	async stop() {
		this.stopping = true;
		clearTimeout(this.legacyTimer);
		clearTimeout(this.reconciliationTimer);
		await this.drain();
	}

	private schedule(work: Promise<unknown>) {
		const task = work.catch(() => {
			console.warn("[kit-server] 会话用量待重新采集");
		});
		this.background.add(task);
		void task.finally(() => this.background.delete(task));
	}

	private async recover(calendar: UsageCalendar) {
		const pageSize = 100;
		const window = this.rollout.reviewWindow(calendar);
		let after = "";
		let retry = false;
		while (!this.stopping) {
			const rows = await this.rollout.pending(calendar, after, pageSize);
			if (window && calendar.at.toISOString() < window.verifyAt) {
				retry ||= rows.some(
					(r) => r.sync_pending || r.duration_pending || (r.synced_until && r.synced_until >= window.recent),
				);
			}
			for (let start = 0; start < rows.length && !this.stopping; start += 4) {
				if (!calendar.active && (await this.calendar()).active) return retry;
				const batch = await Promise.allSettled(
					rows.slice(start, start + 4).map((row) => this.backgroundRead(row.session_id!, { review: calendar })),
				);
				retry ||= batch.some(
					(r) => r.status === "rejected" || r.value?.tokens === false || r.value?.active_seconds === false,
				);
			}
			if (rows.length < pageSize) break;
			after = rows[rows.length - 1]!.session_id!;
		}
		return retry;
	}

	enqueue(sessionId: string, event?: SessionEvent) {
		if (!this.stopping) this.schedule(this.backgroundRead(sessionId, { event }));
	}

	private async recordEvent(row: UsageLimitSession, event: SessionEvent) {
		const calendar = await this.calendar();
		if (!calendar.active) return;
		try {
			await this.meter.live(row, event, calendar);
		} catch {
			if (event.type === "session_status") await this.accounting.retryDuration(row.session_id);
			else await this.meter.failure(row, calendar, { changed: true });
		}
	}

	private async backgroundRead(sessionId: string, { event, review }: { event?: SessionEvent; review?: UsageCalendar }) {
		const initial = await this.accounting.session(sessionId);
		if (!initial?.admission_month) return;
		return this.locked(initial.member_id, async () => {
			const row = await this.accounting.session(sessionId);
			if (!row?.admission_month) return;
			const saved = await this.snapshots.get(sessionId);
			if (saved?.deleted_at || saved?.finalized_at) return;
			if (event) {
				await this.recordEvent(row, event);
				return;
			}
			const result = this.empty();
			const reviewDay =
				review && !row.sync_pending && !row.duration_pending && !row.gap_from
					? this.rollout.reviewWindow(review)?.yesterday
					: undefined;
			if (reviewDay && row.admission_day && row.admission_day > reviewDay) return;
			const durationRetry = !!review && !!row.duration_pending && !row.sync_pending && !row.gap_from;
			await this.collectSession(row, result, { force: !review, reviewDay, durationRetry });
			return result.observations.get(sessionId);
		});
	}

	async capture(sessionId: string, info: GatewaySessionInfo) {
		const initial = await this.accounting.session(sessionId);
		if (!initial?.admission_month) return;
		await this.locked(initial.member_id, async () => {
			const row = await this.accounting.session(sessionId);
			const calendar = await this.calendar();
			if (!row) return;
			if (!calendar.active) {
				await this.accounting.observe(sessionId, this.observationValues(info), calendar.at.toISOString());
				return;
			}
			const result = await this.meter.observe(row, this.observationValues(info), calendar, { force: true });
			if (!result.available.tokens) throw new KitError("conflict", "删除前模型用量尚未确认", { retryable: true });
		});
	}

	private observationValues(info: Pick<SessionDetail, "usage" | "stats">) {
		const usage = SessionUsageSchema.safeParse(info.usage ?? {});
		const stats = SessionStatsSchema.safeParse(info.stats ?? {});
		return {
			...(usage.success ? { input_tokens: usage.data.input_tokens, output_tokens: usage.data.output_tokens } : {}),
			...(stats.success && Number.isSafeInteger(Math.round((stats.data.active_seconds ?? NaN) * 1000))
				? { active_seconds: stats.data.active_seconds }
				: {}),
		};
	}

	async locked<T>(memberId: string, work: () => Promise<T>): Promise<T> {
		const previous = this.locks.get(memberId) ?? Promise.resolve();
		const task = previous.catch(() => {}).then(work);
		this.locks.set(memberId, task);
		try {
			return await task;
		} finally {
			if (this.locks.get(memberId) === task) this.locks.delete(memberId);
		}
	}

	async bounded<T>(promise: Promise<T>): Promise<T> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([
				promise,
				new Promise<never>((_, reject) => {
					timer = setTimeout(
						() => reject(new KitError("provider_error", "用量查询超时，请稍后重试", { retryable: true })),
						this.timeoutMs,
					);
				}),
			]);
		} finally {
			clearTimeout(timer);
		}
	}

	private async collectDetail(row: UsageLimitSession, result: Collection) {
		const sessionId = row.session_id;
		const saved = await this.snapshots.get(sessionId);
		if (saved?.finalized_at && !saved.deleted_at) {
			// 封存先于逐日核对。收尾前只读已核平的账，不能把远端 404 记为缺口或提前结清请求。
			result.observations.set(sessionId, {
				tokens:
					!row.sync_pending &&
					!row.gap_from &&
					row.input_tokens !== null &&
					row.output_tokens !== null &&
					row.input_tokens === saved.input_tokens &&
					row.output_tokens === saved.output_tokens,
				active_seconds: row.active_seconds !== null && row.active_seconds === saved.active_seconds,
			});
			return;
		}
		if (!saved?.deleted_at) {
			const info = await this.bounded(this.gateway.getSession(sessionId));
			if (!info) throw new Error("unavailable");
			return { info, useLastKnown: false };
		}
		return {
			info: {
				session_id: sessionId,
				status: "deleted",
				usage: {
					...(saved.input_tokens !== null ? { input_tokens: saved.input_tokens } : {}),
					...(saved.output_tokens !== null ? { output_tokens: saved.output_tokens } : {}),
				},
				stats: { ...(saved.active_seconds !== null ? { active_seconds: saved.active_seconds } : {}) },
			},
			useLastKnown: saved.finalized_at === null,
		};
	}

	empty(): Collection {
		return { observations: new Map(), details: new Map(), deleted: new Set(), preview: new Map() };
	}

	private async collectDurationOnly(row: UsageLimitSession, calendar: UsageCalendar) {
		try {
			await this.meter.durationOnly(row, calendar);
		} catch {
			await this.accounting.retryDuration(row.session_id);
		}
	}

	private async collectSession(
		row: UsageLimitSession,
		result: Collection,
		options: { force?: boolean; reviewDay?: string; durationRetry?: boolean } = {},
	) {
		const sessionId = row.session_id;
		let detailRead = false;
		try {
			const detail = await this.collectDetail(row, result);
			if (!detail) return;
			const { info, useLastKnown } = detail;
			detailRead = true;
			if (info.status === "deleted") result.deleted.add(sessionId);
			const calendar = await this.calendar();
			const values = this.observationValues(info);
			const running = info.status === "running" || info.status === "rescheduling";
			const observed = calendar.active
				? (
						await this.meter.observe(row, values, calendar, {
							useLastKnown,
							...options,
							deleted: info.status === "deleted",
							waiting: info.stop_reason?.type === "requires_action",
							running,
						})
					).available
				: await this.accounting.observe(sessionId, values, calendar.at.toISOString(), useLastKnown, running);
			result.observations.set(sessionId, observed);
			result.details.set(sessionId, info);
		} catch {
			const calendar = await this.calendar();
			if (row.duration_from && !detailRead) await this.collectDurationOnly(row, calendar);
			// 仅为时长缺口追加的后台查询失败，不应为已核平的 Token 制造新缺口。
			const checkTokens = detailRead || !options.durationRetry;
			if (
				calendar.active &&
				checkTokens &&
				(options.reviewDay || row.sync_pending || row.admission_month === calendar.month)
			) {
				await this.meter.failure(row, calendar, { reviewDay: options.reviewDay });
			}
			result.observations.set(sessionId, { tokens: false, active_seconds: false });
		}
	}

	async collect(
		memberId: string,
		include: (sessionId: string, month: string | null, row: UsageLimitSession) => boolean | Promise<boolean> = () =>
			true,
		result: Collection = this.empty(),
	): Promise<Collection> {
		const rows = [];
		for (const row of await this.accounting.sessions(memberId)) {
			if (!result.observations.has(row.session_id) && (await include(row.session_id, row.admission_month, row))) {
				rows.push(row);
			}
		}
		// 自有基线只在成员锁内写入；普通用量列表的后台刷新不会覆盖它。
		for (let offset = 0; offset < rows.length; offset += 4) {
			await Promise.all(rows.slice(offset, offset + 4).map((row) => this.collectSession(row, result)));
		}
		return result;
	}

	private templateRows(entryId: string, month: string, calendar: UsageCalendar, collected: Collection) {
		return this.accounting
			.templateSessions(entryId, calendar.active ? undefined : month)
			.then((rows) =>
				rows.filter(
					(row) =>
						row.admission_month === month ||
						row.admission_month === collected.durationDay?.slice(0, 7) ||
						row.sync_pending ||
						row.duration_pending,
				),
			);
	}

	private sameProjection(before: UsageLimitSession[], after: UsageLimitSession[]) {
		// 只比较影响增量的基线。其他成员在网络查询期间可能已将这批事件写入共享账本。
		const keys: (keyof UsageLimitSession)[] = [
			"session_id",
			"input_tokens",
			"output_tokens",
			"active_seconds",
			"admission_month",
			"admission_day",
			"duration_revision",
			"expected_input",
			"expected_output",
			"events_from",
			"sync_pending",
			"gap_from",
			"gap_until",
		];
		return (
			before.length === after.length && before.every((row, i) => keys.every((key) => row[key] === after[i]?.[key]))
		);
	}

	/** 分日更正可能不改变会话累计值。最多重做一次只读预览，从不重发写请求。 */
	async templateProjection<T>(
		entryId: string,
		month: string,
		calendar: UsageCalendar,
		collected: Collection,
		total: (rows: UsageLimitSession[], preview: Collection) => Promise<T>,
	): Promise<T> {
		for (let attempt = 0; attempt < 2; attempt++) {
			const rows = await this.templateRows(entryId, month, calendar, collected);
			const preview = {
				...collected,
				observations: new Map(collected.observations),
				preview: new Map(collected.preview),
			};
			await this.previewTemplateSessions(rows, preview, calendar);
			const result = await this.db.transaction(async () => {
				const latest = await this.templateRows(entryId, month, calendar, collected);
				if (this.sameProjection(rows, latest)) return { valid: true as const, value: await total(rows, preview) };
				return {
					valid: false as const,
					retry:
						calendar.durationActive &&
						rows.some(
							(row, i) =>
								row.session_id === latest[i]?.session_id && row.duration_revision !== latest[i]?.duration_revision,
						),
				};
			});
			if (result.valid) return result.value;
			if (!result.retry) break;
		}
		throw new KitError("conflict", "模版用量发生变化，请重试", {
			retryable: true,
			details: { usage_unavailable: true },
		});
	}

	/** 跨成员只读补采：不入账、不写他人基线，未入账增量记入 preview 供共享模版限额合计。 */
	async previewTemplateSessions(rows: UsageLimitSession[], collected: Collection, calendar: UsageCalendar) {
		const pending = rows.filter((row) => !collected.observations.has(row.session_id));
		for (let offset = 0; offset < pending.length; offset += 4) {
			await Promise.all(
				pending.slice(offset, offset + 4).map(async (row) => {
					let detailRead = false;
					try {
						const detail = await this.collectDetail(row, collected);
						if (!detail) return;
						const { info, useLastKnown } = detail;
						detailRead = true;
						const values = this.observationValues(info);
						const preview = calendar.active
							? await this.meter.observe(row, values, calendar, {
									preview: true,
									running: info.status === "running" || info.status === "rescheduling",
									waiting: info.stop_reason?.type === "requires_action",
									useLastKnown,
									deleted: info.status === "deleted",
									durationDay: collected.durationDay,
								})
							: this.accounting.previewDelta(row, values, useLastKnown);
						collected.preview.set(row.session_id, preview);
						collected.observations.set(row.session_id, preview.available);
					} catch {
						if (!detailRead && row.duration_from) {
							const delta = await this.meter.previewDuration(row, calendar, collected.durationDay);
							collected.preview.set(row.session_id, delta);
						}
						// 不回传 Provider 异常，也不把旧账本值伪装成本次读取成功。
						collected.observations.set(row.session_id, { tokens: false, active_seconds: false });
					}
				}),
			);
		}
	}
}
