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
	private activated = false;

	constructor(private readonly db: StoreDatabase) {}

	async calendar(at: Date) {
		if (!this.cutover) {
			await this.db.insertEntityIfAbsent(KitUsageCalendarEntity, { id, cutover_at: nextBeijingMidnight(at) }, ["id"]);
			const row = await this.db.read((manager) => manager.findOneByOrFail(KitUsageCalendarEntity, { id }));
			this.cutover = row.cutover_at;
			this.activated = Boolean(row.activated_at);
		}
		const calendar = new UsageCalendar(this.cutover, at);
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

	/** 崩溃后按持久进度重试，不重新提交用户请求。 */
	async pending(legacy: boolean) {
		return this.db.read((manager) => {
			const query = manager
				.createQueryBuilder(KitUsageLimitSessionsEntity, "s")
				.select(["s.session_id", "s.member_id"]);
			return query
				.where(legacy ? "s.admission_month IS NOT NULL" : "s.sync_pending = 1")
				.orderBy("s.session_id")
				.getMany();
		});
	}
}
