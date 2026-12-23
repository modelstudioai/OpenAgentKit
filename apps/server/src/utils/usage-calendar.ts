import { dayKey, dayResetAtFor, daysAgoKey, monthKey, resetAtFor } from "./utc-dates.ts";

const shift = 8 * 60 * 60 * 1000;

/** 毫秒精度的增减在整数域相加，避免 0.7 + 0.1 导致临界额度误放行。旧账若有更细精度则保留。 */
export function addUsageSeconds(seconds: number, delta: number) {
	const a = Math.round(seconds * 1000);
	const b = Math.round(delta * 1000);
	return a / 1000 === seconds && b / 1000 === delta && Number.isSafeInteger(a + b) ? (a + b) / 1000 : seconds + delta;
}

export function beijingDay(at: Date): string {
	return dayKey(new Date(at.getTime() + shift));
}

export function nextBeijingMidnight(at: Date) {
	return new Date(Date.parse(dayResetAtFor(beijingDay(at))) - shift).toISOString();
}

/** 只用于成员和模版限额。Credits 继续沿用原来的 UTC 日历。 */
export class UsageCalendar {
	readonly active: boolean;
	readonly durationActive: boolean;
	readonly day: string;
	readonly month: string;
	readonly cutoverDay: string;

	constructor(
		readonly cutover: string,
		readonly at: Date,
		durationCutover?: string,
	) {
		this.active = at.toISOString() >= cutover;
		this.durationActive = this.active && !!durationCutover && at.toISOString() >= durationCutover;
		this.cutoverDay = beijingDay(new Date(cutover));
		this.day = this.active ? beijingDay(at) : dayKey(at);
		this.month = this.active ? this.day.slice(0, 7) : monthKey(at);
	}

	get metadata() {
		return {
			accounting_version: this.active ? ("event_v1" as const) : ("legacy" as const),
			cutover_at: this.cutover,
			time_zone: this.active ? ("Asia/Shanghai" as const) : ("UTC" as const),
		};
	}

	daysAgo(offset: number) {
		return daysAgoKey(new Date(this.at.getTime() + (this.active ? shift : 0)), offset);
	}

	hasGap(row: { gap_from: string | null; gap_until: string | null }, period: string) {
		return Boolean(
			row.gap_from &&
				row.gap_until &&
				row.gap_from.slice(0, period.length) <= period &&
				row.gap_until.slice(0, period.length) >= period,
		);
	}

	dayReset(day = this.day) {
		if (day >= this.cutoverDay) return new Date(Date.parse(dayResetAtFor(day)) - shift).toISOString();
		const reset = dayResetAtFor(day);
		return reset > this.cutover ? this.cutover : reset;
	}

	monthReset(month = this.month) {
		const utc = resetAtFor(month);
		const local = new Date(Date.parse(utc) - shift).toISOString();
		return local >= this.cutover ? local : utc;
	}
}
