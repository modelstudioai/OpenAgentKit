import {
	KitError,
	type SessionDetail,
	type SessionEvent,
	SessionStatsSchema,
	SessionUsageSchema,
} from "@openagentkit/sdk/protocol";
import type { GatewaySessionInfo, ProviderGateway } from "../../../gateway/types.ts";
import type { StoreDatabase } from "../../../store/database.ts";
import type { UsageCalendar } from "../../../utils/usage-calendar.ts";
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
	private readonly background = new Set<Promise<void>>();
	private stopping = false;
	private timer?: ReturnType<typeof setTimeout>;
	private activationTimer?: ReturnType<typeof setTimeout>;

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
			this.schedule(this.recover(false));
			return;
		}
		// 提前五分钟尝试收齐旧账。零点后执行中的旧任务自动使用新窗口。
		const delay = Math.max(0, Date.parse(calendar.cutover) - calendar.at.getTime() - 300_000);
		this.timer = setTimeout(() => this.schedule(this.recover(true)), delay);
		this.timer.unref();
		this.activationTimer = setTimeout(
			() => this.schedule(this.activate()),
			Date.parse(calendar.cutover) - calendar.at.getTime(),
		);
		this.activationTimer.unref();
	}

	private async activate() {
		if ((await this.calendar()).active) await this.recover(false);
	}

	async drain() {
		await Promise.allSettled([...this.background]);
	}

	async stop() {
		this.stopping = true;
		clearTimeout(this.timer);
		clearTimeout(this.activationTimer);
		await this.drain();
	}

	private schedule(work: Promise<void>) {
		const task = work.catch(() => {
			console.warn("[kit-server] 会话用量待重新采集");
		});
		this.background.add(task);
		void task.finally(() => this.background.delete(task));
	}

	private async recover(legacy: boolean) {
		const rows = await this.rollout.pending(legacy);
		for (let start = 0; start < rows.length && !this.stopping; start += 4) {
			if (legacy && (await this.calendar()).active) break;
			await Promise.allSettled(rows.slice(start, start + 4).map((row) => this.backgroundRead(row.session_id!)));
		}
	}

	enqueue(sessionId: string, event?: SessionEvent) {
		if (!this.stopping) this.schedule(this.backgroundRead(sessionId, event));
	}

	private async backgroundRead(sessionId: string, event?: SessionEvent) {
		const initial = await this.accounting.session(sessionId);
		if (!initial?.admission_month) return;
		await this.locked(initial.member_id, async () => {
			const row = await this.accounting.session(sessionId);
			if (!row?.admission_month || (await this.snapshots.get(sessionId))?.deleted_at) return;
			const calendar = await this.calendar();
			if (event) {
				if (calendar.active) {
					try {
						await this.meter.live(row, event, calendar);
					} catch {
						await this.meter.failure(row, calendar, true);
					}
				}
				return;
			}
			await this.collectSession(row, this.empty(), true);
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

	private async collectSession(row: UsageLimitSession, result: Collection, force = false) {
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
							force,
							deleted: info.status === "deleted",
							running,
						})
					).available
				: await this.accounting.observe(sessionId, values, calendar.at.toISOString(), useLastKnown, running);
			result.observations.set(sessionId, observed);
			result.details.set(sessionId, info);
		} catch {
			const calendar = await this.calendar();
			if (calendar.active && (row.sync_pending || row.admission_month === calendar.month))
				await this.meter.failure(row, calendar);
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
