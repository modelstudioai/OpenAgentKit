import { KitUsageCalendarEntity } from "../../../entity/tables/kit-usage-calendar.entity.ts";
import { KitUsageLimitAgentMonthsEntity } from "../../../entity/tables/kit-usage-limit-agent-months.entity.ts";
import { KitUsageLimitMonthsEntity } from "../../../entity/tables/kit-usage-limit-months.entity.ts";
import { KitUsageLimitSessionsEntity } from "../../../entity/tables/kit-usage-limit-sessions.entity.ts";
import type { StoreDatabase } from "../../../store/database.ts";
import { nextBeijingMidnight, UsageCalendar } from "../../../utils/usage-calendar.ts";

const id = "event_v1";

/** 切换点由整库共享，重启和按需初始化都不得延后它。 */
export class UsageRolloutService {
	private cutover?: string;
	private durationCutover?: string;
	private activated = false;

	constructor(private readonly db: StoreDatabase) {}

	async calendar(at: Date) {
		if (!this.cutover) {
			await this.db.insertEntityIfAbsent(KitUsageCalendarEntity, { id, cutover_at: nextBeijingMidnight(at) }, ["id"]);
			const row = await this.db.read((manager) => manager.findOneByOrFail(KitUsageCalendarEntity, { id }));
			// 已在用事件 Token 的库也从升级后的首个北京时间零点独立切换时长。
			const durationId = "duration_v1";
			await this.db.insertEntityIfAbsent(
				KitUsageCalendarEntity,
				{ id: durationId, cutover_at: nextBeijingMidnight(at) },
				["id"],
			);
			const duration = await this.db.read((manager) =>
				manager.findOneByOrFail(KitUsageCalendarEntity, { id: durationId }),
			);
			this.durationCutover = duration.cutover_at;
			this.cutover = row.cutover_at;
			this.activated = Boolean(row.activated_at);
		}
		const calendar = new UsageCalendar(this.cutover, at, this.durationCutover);
		if (calendar.active && !this.activated) {
			await this.activate(calendar);
			this.activated = true;
		}
		return calendar;
	}

	private activate(calendar: UsageCalendar) {
		return this.db.transaction(async () => {
			const result = await this.db.write((manager) =>
				manager
					.createQueryBuilder()
					.update(KitUsageCalendarEntity)
					.set({ activated_at: calendar.at.toISOString() })
					.where("id = :id AND activated_at IS NULL", { id })
					.execute(),
			);
			if (!result.affected) return;
			// 原账已包含切换月期初值，单独快照便于核对，后续只累加新事件。
			for (const entity of [KitUsageLimitMonthsEntity, KitUsageLimitAgentMonthsEntity]) {
				await this.db.write((manager) =>
					manager
						.createQueryBuilder()
						.update(entity)
						.set({ opening_tokens: () => "tokens", opening_seconds: () => "active_seconds" })
						.where("month = :month", { month: calendar.cutoverDay.slice(0, 7) })
						.execute(),
				);
			}
		});
	}

	/** 给零点附近刚结束的调用留一次复核机会，避免累计值和历史同时滞后却看似相符。 */
	reviewWindow(calendar: UsageCalendar) {
		const yesterday = calendar.daysAgo(1);
		if (!calendar.active || yesterday < calendar.cutoverDay) return;
		const until = calendar.dayReset(yesterday);
		const boundary = Date.parse(until);
		return {
			yesterday,
			since: calendar.dayReset(calendar.daysAgo(2)),
			until,
			recent: new Date(boundary - 5 * 60_000).toISOString(),
			verifyAt: new Date(boundary + 5 * 60_000).toISOString(),
		};
	}

	/** 按主键翻页，采集成功后行会退出候选集，不能用 offset。 */
	async pending(calendar: UsageCalendar, after: string, limit: number) {
		return this.db.read((manager) => {
			const query = manager
				.createQueryBuilder(KitUsageLimitSessionsEntity, "s")
				.select(["s.session_id", "s.sync_pending", "s.synced_until", "s.duration_pending"])
				.where("s.admission_month IS NOT NULL AND s.session_id > :after", { after })
				.andWhere(
					"NOT EXISTS (SELECT 1 FROM kit_session_usage u WHERE u.session_id = s.session_id AND u.deleted_at IS NOT NULL)",
				)
				.orderBy("s.session_id")
				.take(limit);
			if (!calendar.active) return query.getMany();

			const pending = "s.sync_pending = 1 OR s.gap_from IS NOT NULL OR s.duration_pending = 1";
			const window = this.reviewWindow(calendar);
			if (!window) return query.andWhere(`(${pending})`).getMany();

			// 工具审批沿用原轮受理日，跨日调用也可能没有新受理记录。读取用量本身不算活动。
			return query
				.andWhere(
					`(${pending} OR (
						(s.captured_at IS NULL OR s.captured_at < :until
							OR (s.synced_until >= :recent AND s.captured_at < :verifyAt)) AND (
							s.admission_day = :yesterday
							OR EXISTS (SELECT 1 FROM kit_usage_limit_requests r WHERE r.session_id = s.session_id
								AND r.created_at >= :since AND r.created_at < :until)
							OR EXISTS (SELECT 1 FROM kit_usage_charges c WHERE c.session_id = s.session_id AND c.day = :yesterday)
						)
					))`,
					window,
				)
				.getMany();
		});
	}
}
