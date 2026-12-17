import type { MemberUsageLimitView } from "@openagentkit/sdk/protocol";

const formatter = new Intl.DateTimeFormat("zh-CN", {
	timeZone: "Asia/Shanghai",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	hourCycle: "h23",
});

/** 固定北京时间，不依赖浏览器或宿主时区；计量键和服务端时间戳不改写。 */
export function formatBeijingTime(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "—";
	const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]));
	return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

/** 按日账当时采用的时区解释日键，统一展示为北京时间。 */
export function formatUsageDayStart(day: string, beijing = false): string {
	return formatBeijingTime(`${day}T00:00:00${beijing ? "+08:00" : "Z"}`);
}

/** 同一热力图可以横跨两种日界。旧服务没有版本和时区信息，继续按 UTC 解释。 */
export function usageCalendar(view: MemberUsageLimitView) {
	const beijing = view.time_zone ? view.time_zone === "Asia/Shanghai" : view.accounting_version === "event_v1";
	const cutover = view.cutover_at && formatBeijingTime(view.cutover_at);
	const cutoverDay = cutover?.slice(0, 10);
	const mixedMonth = beijing && cutoverDay?.slice(0, 7) === view.month && cutoverDay !== `${view.month}-01`;
	return {
		beijing,
		cutover,
		mixedMonth,
		start: formatUsageDayStart(view.day_state.day, beijing),
		days: view.daily.map((row) => {
			const legacy = row.tokens_status === "legacy" || !beijing || (cutoverDay && row.day < cutoverDay);
			const todayUnavailable = row.day === view.day_state.day && view.day_state.tokens.used === null;
			return {
				day: row.day,
				start: formatUsageDayStart(row.day, !legacy),
				amount: todayUnavailable || row.tokens_status === "incomplete" ? null : row.tokens,
			};
		}),
	};
}

export type HeatmapDay = ReturnType<typeof usageCalendar>["days"][number];
