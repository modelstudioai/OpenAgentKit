import type {
	MemberUsageLimitView,
	TemplateUsageLimitView,
	TemplateUsageTrend,
	UsageLimitConfig,
	UsageLimitMetricState,
} from "@openagentkit/sdk/protocol";
import { addUsageSeconds, type UsageCalendar } from "../../../utils/usage-calendar.ts";
import type { UsageAccountingService, UsageLimitSession } from "./usage-accounting.ts";
import type { Collection, UsageCollectionService } from "./usage-collection.ts";

/** 按统计周期独立判断完整性，旧账未知不能污染新的计量日。 */
export class UsageReportService {
	constructor(
		private readonly accounting: UsageAccountingService,
		private readonly collector: UsageCollectionService,
	) {}

	private metric(limit: number | null, used: number, available: boolean): UsageLimitMetricState {
		if (!available) return { limit, used: null, remaining: null, status: "unavailable" };
		return {
			limit,
			used,
			remaining: limit === null ? null : limit - used,
			status: limit !== null && used >= limit ? "exceeded" : "ok",
		};
	}

	private async adjustments(calendar: UsageCalendar, scope?: { memberId: string } | { entryId: string }) {
		const gaps = new Set<string>();
		const provisional = new Map<string, number>();
		if (!calendar.active || !scope) return { gaps, provisional };
		const markGap = (day: string | null) => {
			if (!day) return;
			gaps.add(day);
			gaps.add(day.slice(0, 7));
		};
		for (const r of await this.accounting.durationAdjustments(scope)) {
			markGap(r.seconds_gap_day);
			markGap(r.previous_seconds_gap_day);
			if (r.duration_incomplete) markGap(r.duration_day);
			if (!r.duration_day || !r.duration_provisional) continue;
			for (const key of [r.duration_day, r.duration_day.slice(0, 7)])
				provisional.set(key, (provisional.get(key) ?? 0) + Math.round(1000 * r.duration_provisional));
		}
		return { gaps, provisional };
	}

	private durationMetric(
		limit: number | null,
		used: number,
		available: boolean,
		period: string,
		adjustments: Awaited<ReturnType<UsageReportService["adjustments"]>>,
		useEvents: boolean,
	) {
		const complete = available && !adjustments.gaps.has(period);
		if (!useEvents) return this.metric(limit, used, complete);
		return {
			...this.metric(limit, used, true),
			incomplete: !complete,
			provisional_seconds: (adjustments.provisional.get(period) ?? 0) / 1000,
		};
	}

	/** 模版用量逐日趋势：条目逐日账（模版限额账本启用后开始记录），零值补全到今天；
	 * templateId 为 null 时聚合全部模版条目。 */
	async templateDailyTrend(templateId: string | null, days: number): Promise<TemplateUsageTrend> {
		const calendar = await this.collector.calendar();
		const from = calendar.daysAgo(days - 1);
		const gaps = calendar.active ? await this.accounting.templateGaps(templateId) : [];
		const rows = new Map((await this.accounting.templateDailyUsage(templateId, from)).map((row) => [row.day, row]));
		const data = Array.from({ length: days }, (_, index) => {
			const day = calendar.daysAgo(days - 1 - index);
			const row = rows.get(day);
			return {
				day,
				tokens: row?.tokens ?? 0,
				active_seconds: row?.active_seconds ?? 0,
				...this.coverage(calendar, day, gaps),
			};
		});
		return {
			days,
			from_day: from,
			to_day: calendar.day,
			...calendar.metadata,
			since_day: await this.accounting.templateDailySince(templateId),
			data,
		};
	}

	private coverage(calendar: UsageCalendar, day: string, rows: Pick<UsageLimitSession, "gap_from" | "gap_until">[]) {
		if (!calendar.active) return {};
		if (day < calendar.cutoverDay) return { tokens_status: "legacy" as const };
		const missing = rows.some((r) => calendar.hasGap(r, day));
		return { tokens_status: missing ? ("incomplete" as const) : ("complete" as const) };
	}

	async member(
		limits: UsageLimitConfig,
		override: UsageLimitConfig | null,
		memberId: string,
		started: string,
		collected: Collection,
		month: string,
		targetSession?: string,
		dailyDays = 30,
	): Promise<MemberUsageLimitView> {
		const used = await this.accounting.totals(memberId, month);
		// 历史月份的不可读会话不会污染本月；复用它发送时仍须确认本次基线。
		const calendar = await this.collector.calendar();
		const rows = await this.accounting.sessions(memberId);
		const durationDay = collected.durationDay ?? calendar.day;
		const durationMonth = collected.durationDay?.slice(0, 7) ?? month;
		const adjustments = await this.adjustments(calendar, { memberId });
		const useEvents = calendar.durationActive && !collected.durationDay;
		const timeTotals = durationMonth === month ? used : await this.accounting.totals(memberId, durationMonth);
		const relevant = (row: UsageLimitSession) => row.admission_month === month || row.session_id === targetSession;
		const available = (row: UsageLimitSession) => collected.observations.get(row.session_id);
		const covered = (period: string) =>
			rows.every((row) => {
				if (calendar.active && row.gap_from && row.gap_until) return !calendar.hasGap(row, period);
				return !relevant(row) || !!available(row)?.tokens;
			});
		const tokensAvailable = covered(month);
		const secondsAvailable = rows.every(
			(row) =>
				(useEvents && !!row.duration_from) ||
				(row.admission_month !== durationMonth && row.session_id !== targetSession) ||
				available(row)?.active_seconds,
		);
		const dayTokensAvailable = calendar.active ? covered(calendar.day) : tokensAvailable && !used.tokens_unknown;
		const daySecondsAvailable = calendar.active
			? rows.every(
					(row) =>
						(useEvents && !!row.duration_from) ||
						(row.admission_day !== durationDay && row.session_id !== targetSession) ||
						available(row)?.active_seconds,
				)
			: secondsAvailable && !used.active_seconds_unknown;
		const dailyMap = new Map(
			(await this.accounting.dailyUsage(memberId, calendar.daysAgo(dailyDays - 1))).map((row) => [row.day, row]),
		);
		const daily = Array.from({ length: dailyDays }, (_, index) => {
			const day = calendar.daysAgo(dailyDays - 1 - index);
			const row = dailyMap.get(day);
			return {
				day,
				tokens: row?.tokens ?? 0,
				active_seconds: row?.active_seconds ?? 0,
				...this.coverage(calendar, day, rows),
				...(calendar.active && day === calendar.day && !dayTokensAvailable
					? { tokens_status: "incomplete" as const }
					: {}),
			};
		});
		// 旧轮次审批仍按原受理周期判断，新轮次使用当前自然日、月。
		const day = calendar.day;
		const dayUsed = await this.accounting.memberDayTotals(memberId, day);
		const timeDay = durationDay === day ? dayUsed : await this.accounting.memberDayTotals(memberId, durationDay);
		return {
			member_id: memberId,
			...calendar.metadata,
			month,
			reset_at: calendar.monthReset(month),
			limits,
			override,
			tokens: this.metric(limits.monthly_tokens, used.tokens, tokensAvailable && !used.tokens_unknown),
			active_seconds: this.durationMetric(
				limits.monthly_active_seconds,
				timeTotals.active_seconds,
				secondsAvailable && !timeTotals.active_seconds_unknown,
				durationMonth,
				adjustments,
				useEvents,
			),
			day_state: {
				day,
				reset_at: calendar.dayReset(day),
				tokens: this.metric(limits.daily_tokens, dayUsed.tokens, dayTokensAvailable),
				active_seconds: this.durationMetric(
					limits.daily_active_seconds,
					timeDay.active_seconds,
					daySecondsAvailable,
					durationDay,
					adjustments,
					useEvents,
				),
			},
			accounting_started_at: started,
			daily,
			...(tokensAvailable || secondsAvailable ? { refreshed_at: calendar.at.toISOString() } : {}),
		};
	}

	private includePreviews(
		calendar: UsageCalendar,
		rows: UsageLimitSession[],
		collected: Collection,
		totals: {
			durationDay: string;
			durationMonth: string;
			dayTokensKnown: boolean;
			daySecondsKnown: boolean;
			tokensAvailable: boolean;
			secondsAvailable: boolean;
			tokens: number;
			seconds: number;
			dayTokens: number;
			daySeconds: number;
		},
	) {
		const { durationDay, durationMonth } = totals;
		const { day, month } = calendar;
		for (const row of rows) {
			const available = collected.observations.get(row.session_id);
			if (!available?.tokens) {
				totals.tokensAvailable &&= calendar.active && Boolean(row.gap_from) && !calendar.hasGap(row, month);
				totals.dayTokensKnown &&= calendar.active && Boolean(row.gap_from) && !calendar.hasGap(row, day);
			}
			if (!available?.active_seconds) {
				totals.secondsAvailable &&= calendar.active && row.admission_month !== durationMonth;
				totals.daySecondsKnown &&= calendar.active && row.admission_day !== durationDay;
			}
			const preview = collected.preview.get(row.session_id);
			if (preview) {
				totals.tokens += preview.tokenDelta;
				totals.seconds = addUsageSeconds(totals.seconds, preview.secondsDelta);
				totals.dayTokens += preview.dayTokens ?? preview.tokenDelta;
				totals.daySeconds = addUsageSeconds(totals.daySeconds, preview.daySeconds ?? preview.secondsDelta);
			}
		}
	}

	/** 已记账的条目汇总和其他成员尚未落账的预览按发生周期分别合计。 */
	async templateAdmissionTotals(
		calendar: UsageCalendar,
		entryId: string,
		month: string,
		rows: UsageLimitSession[],
		collected: Collection,
	) {
		const monthTotals = await this.accounting.agentTotals(entryId, month);
		const day = calendar.day;
		const durationDay = collected.durationDay ?? day;
		const durationMonth = collected.durationDay?.slice(0, 7) ?? month;
		const useEvents = calendar.durationActive && !collected.durationDay;
		const gaps = useEvents ? new Set<string>() : (await this.adjustments(calendar, { entryId })).gaps;
		const monthSeconds =
			durationMonth === month ? monthTotals : await this.accounting.agentTotals(entryId, durationMonth);
		const dayTotals = await this.accounting.agentDayTotals(entryId, day);
		const daySeconds = durationDay === day ? dayTotals : await this.accounting.agentDayTotals(entryId, durationDay);
		const totals = {
			dayKey: day,
			durationDay,
			durationMonth,
			dayTokensKnown: true,
			daySecondsKnown: !gaps.has(durationDay),
			tokens: monthTotals.tokens,
			seconds: monthSeconds.active_seconds,
			dayTokens: dayTotals.tokens,
			daySeconds: daySeconds.active_seconds,
			tokensAvailable: true,
			secondsAvailable: !gaps.has(durationMonth),
		};
		this.includePreviews(calendar, rows, collected, totals);
		return {
			...totals,
			// 月账未知标记与会话读取失败都会让合计不可信；日账无标记，只受读取失败影响。
			monthTokensUnknown: monthTotals.tokens_unknown !== 0 || !totals.tokensAvailable,
			monthSecondsUnknown: !useEvents && (monthSeconds.active_seconds_unknown !== 0 || !totals.secondsAvailable),
			dayTokensUnknown: !totals.dayTokensKnown,
			daySecondsUnknown: !useEvents && !totals.daySecondsKnown,
		};
	}

	async template(
		templateId: string,
		entryId: string | null,
		override: UsageLimitConfig | null,
	): Promise<TemplateUsageLimitView> {
		const limits = override ?? {
			monthly_tokens: null,
			monthly_active_seconds: null,
			daily_tokens: null,
			daily_active_seconds: null,
		};
		const calendar = await this.collector.calendar();
		const month = calendar.month;

		const gaps = calendar.active && entryId ? await this.accounting.templateGaps(templateId) : [];
		const adjustments = await this.adjustments(calendar, entryId ? { entryId } : undefined);
		const used = entryId
			? await this.accounting.agentTotals(entryId, month)
			: { tokens: 0, active_seconds: 0, tokens_unknown: 0, active_seconds_unknown: 0 };
		const day = calendar.day;
		const dayUsed = entryId ? await this.accounting.agentDayTotals(entryId, day) : { tokens: 0, active_seconds: 0 };
		return {
			template_id: templateId,
			...calendar.metadata,
			month,
			reset_at: calendar.monthReset(month),
			limits,
			override,
			tokens: this.metric(
				limits.monthly_tokens,
				used.tokens,
				Boolean(entryId) && !used.tokens_unknown && !gaps.some((row) => calendar.hasGap(row, month)),
			),
			active_seconds: this.durationMetric(
				limits.monthly_active_seconds,
				used.active_seconds,
				Boolean(entryId) && !used.active_seconds_unknown,
				month,
				adjustments,
				calendar.durationActive && !!entryId,
			),
			day_state: {
				day,
				reset_at: calendar.dayReset(day),
				tokens: this.metric(
					limits.daily_tokens,
					dayUsed.tokens,
					Boolean(entryId) && !gaps.some((row) => calendar.hasGap(row, day)),
				),
				active_seconds: this.durationMetric(
					limits.daily_active_seconds,
					dayUsed.active_seconds,
					Boolean(entryId),
					day,
					adjustments,
					calendar.durationActive && !!entryId,
				),
			},
			...(entryId ? { refreshed_at: calendar.at.toISOString() } : {}),
		};
	}
}
