import {
	isMainTurnEnd,
	isProviderRunning,
	type SessionEvent,
	sessionStatusOf,
	stopReasonOf,
} from "../protocol/events.ts";

/** 根据主会话状态事件得到的本轮执行信息。无法核对时间时保留正常完成证据，时长为 null。 */
export type ProviderTurn =
	| {
			status: "active";
			startEventId: string;
			/** 上一主轮终态事件 ID。首轮为 null，无法核实为 undefined。 */
			previousEndEventId?: string | null;
	  }
	| { status: "completed"; startEventId: string; activeMs: number | null };

interface Execution {
	startEventId: string;
	runningSince?: number;
	pausedAt?: number;
	activeMs: number | null;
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

function isPaused(status: string, reason: unknown) {
	return status === "rescheduling" || (status === "idle" && reason === "requires_action");
}

function completeTurn(current: Execution, status: string, reason: unknown, at: number): ProviderTurn | null {
	if (status !== "idle" || reason !== "end_turn" || !current.startEventId) return null;
	const activeMs = current.pausedAt !== undefined && at >= current.pausedAt ? current.activeMs : null;
	return { status: "completed", startEventId: current.startEventId, activeMs };
}

/** 复用事件账本的顺序。只累计 Provider 声明运行的区间，乐观消息与连接状态不参与。 */
export function projectProviderTurn(observations: readonly { event: SessionEvent }[]): ProviderTurn | null {
	let current: Execution | undefined;
	let previousEndEventId: string | null | undefined = null;
	let completed: ProviderTurn | null = null;
	for (const { event } of observations) {
		const status = sessionStatusOf(event);
		if (!status) continue;
		if (isProviderRunning(status)) {
			current = startRunning(current, event);
			completed = null;
			continue;
		}
		// 重连历史可能只保留复用 ID 的最新 running，此时仍须保留该事件之前的主轮终态。
		if (isMainTurnEnd(event)) previousEndEventId = event.event_id || undefined;
		if (!current) continue;
		const reason = stopReasonOf(event)?.type;
		const at = Date.parse(event.created_at ?? "");
		stopRunning(current, at);
		if (isPaused(status, reason)) continue;
		completed = completeTurn(current, status, reason, at);
		current = undefined;
	}
	return current?.startEventId
		? { status: "active", startEventId: current.startEventId, previousEndEventId }
		: completed;
}
