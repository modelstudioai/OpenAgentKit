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
		db: StoreDatabase,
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
				retry ||= rows.some((r) => r.sync_pending || (r.synced_until && r.synced_until >= window.recent));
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
			await this.meter.failure(row, calendar, { changed: true });
		}
	}

	private async backgroundRead(sessionId: string, { event, review }: { event?: SessionEvent; review?: UsageCalendar }) {
		const initial = await this.accounting.session(sessionId);
		if (!initial?.admission_month) return;
		return this.locked(initial.member_id, async () => {
			const row = await this.accounting.session(sessionId);
			if (!row?.admission_month || (await this.snapshots.get(sessionId))?.deleted_at) return;
			if (event) {
				await this.recordEvent(row, event);
				return;
			}
			const result = this.empty();
			const reviewDay =
				review && !row.sync_pending && !row.gap_from ? this.rollout.reviewWindow(review)?.yesterday : undefined;
			if (reviewDay && row.admission_day && row.admission_day > reviewDay) return;
			await this.collectSession(row, result, { force: !review, reviewDay });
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
			...(stats.success ? { active_seconds: stats.data.active_seconds } : {}),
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

	private async readDetail(sessionId: string): Promise<{ info: GatewaySessionInfo | null; useLastKnown: boolean }> {
		const saved = await this.snapshots.get(sessionId);
		if (!saved?.deleted_at)
			return { info: await this.bounded(this.gateway.getSession(sessionId)), useLastKnown: false };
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

	private async collectSession(
		row: UsageLimitSession,
		result: Collection,
		options: { force?: boolean; reviewDay?: string } = {},
	) {
		const sessionId = row.session_id;
		try {
			const { info, useLastKnown } = await this.readDetail(sessionId);
			if (!info) throw new Error("unavailable");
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
							running,
						})
					).available
				: await this.accounting.observe(sessionId, values, calendar.at.toISOString(), useLastKnown, running);
			result.observations.set(sessionId, observed);
			result.details.set(sessionId, info);
		} catch {
			const calendar = await this.calendar();
			if (calendar.active && (options.reviewDay || row.sync_pending || row.admission_month === calendar.month)) {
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

	/** 跨成员只读补采：不入账、不写他人基线，未入账增量记入 preview 供共享模版限额合计。 */
	async previewTemplateSessions(rows: UsageLimitSession[], collected: Collection, calendar: UsageCalendar) {
		const pending = rows.filter((row) => !collected.observations.has(row.session_id));
		for (let offset = 0; offset < pending.length; offset += 4) {
			await Promise.all(
				pending.slice(offset, offset + 4).map(async (row) => {
					try {
						const { info, useLastKnown } = await this.readDetail(row.session_id);
						if (!info) throw new Error("unavailable");
						const values = this.observationValues(info);
						const preview = calendar.active
							? await this.meter.observe(row, values, calendar, {
									preview: true,
									useLastKnown,
									deleted: info.status === "deleted",
									durationDay: collected.durationDay,
								})
							: this.accounting.previewDelta(row, values, useLastKnown);
						collected.preview.set(row.session_id, preview);
						collected.observations.set(row.session_id, preview.available);
					} catch {
						// 不回传 Provider 异常，也不把旧账本值伪装成本次读取成功。
						collected.observations.set(row.session_id, { tokens: false, active_seconds: false });
					}
				}),
			);
		}
	}
}
