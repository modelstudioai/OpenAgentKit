import { type SessionEvent, sessionStatusOf, stopReasonOf } from "../protocol/index.ts";

/** 根据主会话状态事件得到的本轮执行信息。无法核对时间时保留正常完成证据，时长为 null。 */
export type ProviderTurn =
	| { status: "active"; startEventId: string }
	| { status: "completed"; startEventId: string; activeMs: number | null };

interface Execution {
	startEventId: string;
	runningSince?: number;
	pausedAt?: number;
	activeMs: number | null;
}

export function isProviderRunning(status: string | undefined): boolean {
	return status === "running" || status === "busy" || status === "in_progress";
}

function startRunning(current: Execution | undefined, event: SessionEvent): Execution {
	if (current?.runningSince !== undefined) return current;
	const at = Date.parse(event.created_at ?? "");
	if (!current) return { startEventId: event.event_id ?? "", runningSince: at, activeMs: 0 };
	if (current.pausedAt !== undefined && !(at >= current.pausedAt)) current.activeMs = null;
	current.runningSince = at;
	return current;
}

function stopRunning(current: Execution, at: number) {
	if (current.runningSince === undefined) return;
	const duration = at - current.runningSince;
	current.activeMs = current.activeMs !== null && duration >= 0 ? current.activeMs + duration : null;
	current.runningSince = undefined;
	current.pausedAt = at;
}

function completeTurn(current: Execution, status: string, reason: unknown, at: number): ProviderTurn | null {
	if (status !== "idle" || reason !== "end_turn" || !current.startEventId) return null;
	const activeMs = current.pausedAt !== undefined && at >= current.pausedAt ? current.activeMs : null;
	return { status: "completed", startEventId: current.startEventId, activeMs };
}

/** 复用事件账本的顺序。只累计 Provider 声明运行的区间，乐观消息与连接状态不参与。 */
export function projectProviderTurn(observations: readonly { event: SessionEvent }[]): ProviderTurn | null {
	let current: Execution | undefined;
	let completed: ProviderTurn | null = null;
	for (const { event } of observations) {
		const status = sessionStatusOf(event);
		if (!status) continue;
		if (isProviderRunning(status)) {
			current = startRunning(current, event);
			completed = null;
			continue;
		}
		if (!current) continue;
		const reason = stopReasonOf(event)?.type;
		const at = Date.parse(event.created_at ?? "");
		stopRunning(current, at);
		if (status === "rescheduling" || (status === "idle" && reason === "requires_action")) continue;
		completed = completeTurn(current, status, reason, at);
		current = undefined;
	}
	return current?.startEventId ? { status: "active", startEventId: current.startEventId } : completed;
}
