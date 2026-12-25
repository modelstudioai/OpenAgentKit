import type { SessionReconcileConfig } from "../config.ts";

function pad(value: number) {
	return String(value).padStart(2, "0");
}

function part(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes) {
	return parts.find((entry) => entry.type === type)?.value ?? "00";
}

export function zonedClock(now: Date, timeZone: string) {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).formatToParts(now);
	return {
		date: `${part(parts, "year")}-${part(parts, "month")}-${part(parts, "day")}`,
		minutes: Number(part(parts, "hour")) * 60 + Number(part(parts, "minute")),
	};
}

export function utcFromZoned(date: string, hour: number, minute: number, timeZone: string) {
	const wanted = `${date}T${pad(hour)}:${pad(minute)}:00`;
	let utc = Date.parse(`${wanted}Z`);
	for (let i = 0; i < 3; i += 1) {
		const clock = zonedClock(new Date(utc), timeZone);
		const shown = `${clock.date}T${pad(Math.floor(clock.minutes / 60))}:${pad(clock.minutes % 60)}:00`;
		utc += Date.parse(`${wanted}Z`) - Date.parse(`${shown}Z`);
	}
	return new Date(utc);
}

function clockMinutes(value: string) {
	const [hour, minute] = value.split(":").map(Number);
	return (hour ?? 0) * 60 + (minute ?? 0);
}

export function reconcileWindow(now: Date, config: SessionReconcileConfig) {
	const clock = zonedClock(now, config.timeZone);
	const startMinutes = config.startHour * 60 + config.startMinute;
	const restMinutes = clockMinutes(config.restAt);
	const untilMinutes = clockMinutes(config.until);
	const started = utcFromZoned(clock.date, config.startHour, config.startMinute, config.timeZone);
	const restAt = utcFromZoned(clock.date, Math.floor(restMinutes / 60), restMinutes % 60, config.timeZone);
	const until = utcFromZoned(clock.date, Math.floor(untilMinutes / 60), untilMinutes % 60, config.timeZone);
	return {
		date: clock.date,
		inWindow: clock.minutes >= startMinutes && clock.minutes < untilMinutes,
		afterUntil: clock.minutes >= untilMinutes,
		beforeStart: clock.minutes < startMinutes,
		windowStartedAt: started.toISOString(),
		recentSince: new Date(started.getTime() - 24 * 60 * 60 * 1000).toISOString(),
		restAt,
		until,
	};
}
