import {
	interruptThreadOf,
	isInboxOnly,
	isMainTurnEnd,
	isProviderRunning,
	type SessionEvent,
	sessionStatusOf,
	stopReasonOf,
	threadIdOf,
} from "../protocol/events.ts";

/** 根据主会话状态事件得到的本轮执行信息。无法核对时间时保留正常完成证据，时长为 null。 */
export type ProviderTurn =
	| {
			status: "active";
			startEventId: string;
			/** 上一主轮终态事件 ID。首轮为 null，无法核实为 undefined。 */
			previousEndEventId?: string | null;
			/** 经主会话回显核实的本轮输入。缺失或归属不明确时不可发起引导。 */
			inputEventId?: string;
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

/** SDK 投影和服务端原轮核对共用。只识别回显身份，不以消息到达启动或结束执行。 */
export function createTurnInputTracker() {
	// null 表示有回显但归属不明，undefined 表示尚未观察到本轮输入。
	let input: string | null | undefined;
	let latestInputId: string | undefined;
	const seen = new Set<string>();
	let running = false;
	let interrupted = false;
	let multiple = false;
	let previousGap = false;
	const ends = new Set<string>();

	function finish(id?: string) {
		// 同一终态覆盖了更早的分界时，多个旧轮输入可能都留在这一个终态之前。
		previousGap = multiple || (!!id && ends.has(id));
		if (id) ends.add(id);
		input = undefined;
		latestInputId = undefined;
		running = false;
		interrupted = false;
		multiple = false;
	}

	function receive(id: string | undefined, delivery: unknown, live: boolean) {
		if (input !== undefined && delivery === "steer" && !interrupted) return;
		latestInputId = id || undefined;
		// 只有连续流能证明期间没有终态。单次回放中的 running 可能是原位覆盖的结果。
		if (input !== undefined && live && running && !interrupted && delivery === "next_turn") return;
		// 主中断能分隔已被同 ID 快照合并的输入。缺少此证据时，不猜测多个候选的归属。
		multiple ||= input !== undefined;
		input = input === undefined || interrupted ? id || null : null;
		interrupted = false;
	}

	function observe(event: SessionEvent, live = false) {
		if (threadIdOf(event)) return;
		if (isMainTurnEnd(event)) return finish(event.event_id);
		running ||= isProviderRunning(sessionStatusOf(event));
		interrupted ||= event.type === "interrupt" && !interruptThreadOf(event);
		if (event.type !== "message" || event.role !== "user" || isInboxOnly(event)) return;
		if (event.event_id && seen.has(event.event_id)) return;
		if (event.event_id) seen.add(event.event_id);
		receive(event.event_id, event.metadata?.kit_delivery, live);
	}

	function current() {
		return {
			inputEventId: input ?? undefined,
			latestInputId,
			requiresInputId: multiple || previousGap,
		};
	}
	return { observe, current };
}

/** 复用事件账本的顺序。只累计 Provider 声明运行的区间，乐观消息与连接状态不参与。 */
export function projectProviderTurn(
	observations: readonly { event: SessionEvent }[],
	inputEventId?: string,
): ProviderTurn | null {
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
		? { status: "active", startEventId: current.startEventId, previousEndEventId, inputEventId }
		: completed;
}
