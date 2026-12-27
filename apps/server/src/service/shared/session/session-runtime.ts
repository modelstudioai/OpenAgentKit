import { Injectable } from "@nestjs/common";
import {
	createTurnInputTracker,
	type EventEntry,
	type OptimisticOverlay,
	projectPhase,
	type TurnPhase,
	transportPosition,
} from "@openagentkit/sdk/chat";
import {
	deriveApprovalState,
	isMainTurnEnd,
	isProviderRunning,
	type SessionEvent,
	sessionStatusOf,
	stableEventId,
	stopReasonOf,
	threadIdOf,
} from "@openagentkit/sdk/protocol";
import type { EventBuffer } from "../../../utils/event-buffer.ts";

/** 已受理但尚未被 Provider 终态证明完成的回合；只保存 ID 和状态证据，不保存消息正文。 */
export interface AcceptedTurn {
	eventIds: string[];
	previousStatus: string | null;
	clientMessageId?: string;
	knownUserIds: Set<string>;
	after: number;
	sequence: number;
}

export type SessionRuntimeStatus = "running" | "requires_action" | "failed" | "idle";
type QueueTransition = { previousEnd?: string; running: boolean; user?: SessionEvent };

@Injectable()
export class SessionRuntimeService {
	private readonly endedStatuses = new Set(["idle", "terminated", "archived", "completed", "failed", "stopped"]);

	private isTerminal(status: string | null | undefined, reason: unknown) {
		return this.endedStatuses.has(status ?? "") && reason !== "requires_action";
	}

	detailEnded(info?: { status: string; stop_reason?: { type: string } }) {
		return this.isTerminal(info?.status, info?.stop_reason?.type);
	}

	eventEnded(event?: SessionEvent) {
		return Boolean(event && this.isTerminal(sessionStatusOf(event), stopReasonOf(event)?.type));
	}

	private deliveredInput(event: SessionEvent) {
		const delivery = event.metadata?.ma_delivery;
		return event.type === "message" && event.role === "user" && delivery !== "pending" && delivery !== "canceled";
	}

	private queueInputId(event?: SessionEvent, accepted?: ReadonlySet<string>) {
		if (!event?.event_id) return;
		// 历史可能省略投递元数据。只有本会话受理过的 Inbox 事件且已验证新轮起点才参与归月。
		const delivery = event.metadata?.kit_delivery;
		if (delivery === "next_turn" || (!delivery && accepted?.has(event.event_id))) return event.event_id;
	}

	private observeQueueInput(
		next: QueueTransition,
		event: SessionEvent,
		started: Map<string, string | undefined>,
		accepted?: ReadonlySet<string>,
	) {
		next.running ||= isProviderRunning(sessionStatusOf(event));
		if (this.deliveredInput(event)) next.user ??= event;
		if (!next.running || !next.user) return next;
		const id = this.queueInputId(next.user, accepted);
		if (id) started.set(id, next.previousEnd);
	}

	/** 排队转引导后也可能保留 next_turn。只认主轮结束后的首条输入与新的 running，二者顺序不限。 */
	queueStarts(events: SessionEvent[]) {
		return this.queueProgress(events).starts;
	}

	private queuePositions(events: SessionEvent[]) {
		const positions = new Map<string, number>();
		for (const [index, event] of events.entries()) {
			if (!event.event_id || threadIdOf(event)) continue;
			// 终态按首次出现定位。相同 ID 的更晚终态不能越过缺失段；用户回显按最后快照定位。
			if (event.role === "user" || (this.eventEnded(event) && !positions.has(event.event_id)))
				positions.set(event.event_id, index);
		}
		return positions;
	}

	queueProgress(
		events: SessionEvent[],
		activeDetail = false,
		accepted?: ReadonlySet<string>,
		priorInputByStatus?: ReadonlyMap<string, string>,
	) {
		const positions = this.queuePositions(events);
		// 旧 running 早于用户输入创建并原位改为 idle 时，仅跳过受理排队前已见的输入。
		const priorPosition = (event: SessionEvent) => {
			const prior = event.event_id && priorInputByStatus?.get(event.event_id);
			return prior ? (positions.get(prior) ?? -1) : -1;
		};
		let priorInput = -1;
		const started = new Map<string, string | undefined>();
		const awaitingRun = new Set<string>();
		let missingInputAfter = -1;
		let previousEnd = -1;
		let next: QueueTransition | undefined;
		const finishSegment = (end?: SessionEvent) => {
			if (!next) return;
			const id = this.queueInputId(next.user, accepted);
			if (id) awaitingRun.add(id);
			// 相邻不同终态间的运行和回显可能都迟到。同一终态的重复快照不构成新轮。
			const missing = end
				? !next.user && (next.running || next.previousEnd !== end.event_id)
				: next.running || activeDetail;
			if (missing) missingInputAfter = previousEnd;
		};
		for (const [index, event] of events.entries()) {
			if (threadIdOf(event)) continue;
			if (this.eventEnded(event)) {
				finishSegment(event);
				previousEnd = index;
				priorInput = priorPosition(event);
				next = { previousEnd: event.event_id, running: false };
				continue;
			}
			if (index <= priorInput && this.deliveredInput(event)) continue;
			if (next) next = this.observeQueueInput(next, event, started, accepted);
		}
		finishSegment();
		return { starts: started, missingInputAfter, awaitingRun, positions };
	}

	private statusValues(event: SessionEvent) {
		return [event.event_id, sessionStatusOf(event), stopReasonOf(event)?.type];
	}

	private statusValue(event: SessionEvent) {
		return JSON.stringify(this.statusValues(event));
	}

	/** 与 SDK providerTurn 对齐，审批恢复时仍取同轮第一次 running。 */
	private activeTurn(events: SessionEvent[]) {
		let first: SessionEvent | undefined;
		let boundary: string | null | undefined = null;
		let user = false;
		let missingStart = false;
		const prior = new Set<string>();
		const inputs = createTurnInputTracker();
		for (const event of events) {
			inputs.observe(event);
			const status = sessionStatusOf(event);
			if (isMainTurnEnd(event)) {
				if (first?.event_id) prior.add(first.event_id);
				missingStart ||= user && !first?.event_id;
				boundary = event.event_id || undefined;
				first = undefined;
				user = false;
			} else if (isProviderRunning(status)) first ??= event;
			else if (status === "rescheduling" || status === "idle") {
				// 非终态 idle 即等待审批。去重后只剩暂停与恢复时，后续 running 无法证明原轮起点。
				missingStart ||= !first?.event_id;
			} else user ||= this.deliveredInput(event) && !threadIdOf(event);
		}
		return { start: first?.event_id, boundary, prior, missingStart, ...inputs.current() };
	}

	activeTurnId(events: SessionEvent[]) {
		return this.activeTurn(events).start;
	}

	matchesTurn(
		events: SessionEvent[],
		id?: string,
		expectedBoundary?: string | null,
		expectedInputId?: string,
		observedInput?: (latest: string) => string | undefined,
	) {
		const { start, boundary, prior, missingStart, inputEventId, latestInputId, requiresInputId } =
			this.activeTurn(events);
		// 历史已覆盖分界，或重复出现同一个终态 ID 时，一对状态 ID 也不足以证明同轮。
		if (start && requiresInputId && !expectedInputId) return false;
		if (!id) return true;
		if (id !== start || boundary === undefined) return false;
		if (expectedInputId !== undefined) {
			const current = inputEventId ?? (latestInputId && observedInput?.(latestInputId));
			if (current !== expectedInputId) return false;
		}
		// 老客户端只有起始 ID。历史出现复用或前轮起点已被合并时，单个 ID 不足以唯一定位。
		if (expectedBoundary === undefined) return !prior.has(id) && !missingStart;
		return boundary === expectedBoundary;
	}

	/** 轮次按主会话的终态分隔，等待审批与恢复 running 均不换轮。 */
	deliveryBoundary(events: SessionEvent[]) {
		let ended = 0;
		let previous: string | undefined;
		let start: string | undefined;
		for (const event of events) {
			if (event.type !== "session_status") continue;
			if (this.eventEnded(event)) {
				ended++;
				previous = this.statusValue(event);
				start = undefined;
			} else start ??= event.event_id;
		}
		return JSON.stringify([ended, previous, start]);
	}

	/** 同 ID 状态原位变回 running 时，仍须检查准入期间的实时终态。缓存重置或丢失变更时无法证明同轮。 */
	crossedTurn(cursor: { epoch: string; sequence: number } | undefined, buffer?: EventBuffer) {
		if (!cursor) return false;
		if (!buffer || cursor.epoch !== buffer.epoch) return true;
		const count = buffer.sequence - cursor.sequence;
		if (count > buffer.changes.length) return true;
		return count > 0 && buffer.changes.slice(-count).some(({ event }) => this.eventEnded(event));
	}

	private statusCursor(event: SessionEvent, buffer?: EventBuffer) {
		if (!buffer?.latestStatus || this.statusValue(buffer.latestStatus) !== this.statusValue(event)) return;
		const position = event.event_id ? buffer.positions.get(event.event_id) : undefined;
		return position === undefined ? undefined : buffer.latest.get(position);
	}

	/** 只持久化状态身份、状态值和内存变更游标，不保存事件正文。 */
	statusMarker(event?: SessionEvent, buffer?: EventBuffer, inboxHistory?: SessionEvent[]) {
		if (!event) return "[]";
		const marker = [...this.statusValues(event), this.statusCursor(event, buffer) ?? null];
		// 第五项预留给分月采样。第六、七项分别记录前一主轮终态与受理前已见的最后一条主输入。
		if (inboxHistory) {
			const previous = inboxHistory.findLast((item) => !threadIdOf(item) && this.eventEnded(item));
			const input = inboxHistory.findLast((item) => !threadIdOf(item) && this.deliveredInput(item));
			marker.push(null, previous?.event_id ?? null, input?.event_id ?? null);
		}
		return JSON.stringify(marker);
	}

	private sequenceInEpoch(cursor: unknown, epoch: string) {
		if (typeof cursor !== "string" || !cursor.startsWith(`${epoch}:`)) return null;
		const sequence = Number(cursor.slice(epoch.length + 1));
		return Number.isSafeInteger(sequence) && sequence > 0 ? sequence : null;
	}

	private receiptDelivered(events: SessionEvent[], id: string, previous: unknown[] | null) {
		const index = events.findLastIndex((event) => event.event_id === id);
		const event = events[index];
		if (!event) return false;
		if (event.type !== "message" || event.role !== "user") return true;
		if (event.metadata?.ma_delivery === "pending") return false;
		if (event.metadata?.ma_delivery === "canceled") return true;
		if (
			event.metadata?.kit_delivery !== "next_turn" ||
			typeof previous?.[1] !== "string" ||
			!isProviderRunning(previous[1])
		)
			return true;
		if (threadIdOf(event)) return false;
		// 同轮注入可保留 next_turn，必须在原轮内完成投递。旧轮已结束后的首条回显要等新轮运行并结束。
		const end = events.findIndex((item, i) => i > index && this.eventEnded(item));
		if (end < 0) return false;
		const start = events.findIndex((item) => item.event_id === previous[0]);
		if (start >= 0 && start < index && !events.slice(start, index).some((item) => this.eventEnded(item)))
			return event.metadata?.event_status === "completed";
		const prior =
			typeof previous[0] === "string" && typeof previous[6] === "string"
				? new Map([[previous[0], previous[6]]])
				: undefined;
		return this.queueProgress(events.slice(0, end), false, undefined, prior).starts.has(id);
	}

	requestFinished(
		events: SessionEvent[],
		status: SessionEvent | undefined,
		request: { event_ids: string | null; previous_status: string | null },
		buffer?: EventBuffer,
	) {
		if (!status || !this.eventEnded(status)) return false;
		const ids = JSON.parse(request.event_ids ?? "[]") as string[];
		const previous = request.previous_status === null ? null : (JSON.parse(request.previous_status) as unknown[]);
		if (!ids.every((id) => this.receiptDelivered(events, id, previous))) return false;
		// 本轮状态快照可能创建在用户消息之前，再原位更新为结束；数组位置不是更新时间。
		if (previous && JSON.stringify(previous.slice(0, 3)) !== this.statusValue(status)) return true;
		// 旧请求缺少发送前摘要时，仅保留新事件创建顺序能证实的路径，不把旧状态的原位更新当新事件。
		if (!previous && ids.length) {
			const statusPosition = events.findIndex((event) => event.event_id === status.event_id);
			if (ids.every((id) => events.findIndex((event) => event.event_id === id) < statusPosition)) return true;
		}
		if (!buffer || !previous) return false;
		const before = this.sequenceInEpoch(previous[3], buffer.epoch);
		const completed = this.sequenceInEpoch(this.statusCursor(status, buffer), buffer.epoch);
		if (before === null || completed === null || completed <= before) return false;
		// 跨轮完全复用同一状态身份和值时，只接受同一缓冲世代中晚于本轮回显的主状态更新。
		return ids.every((id) => {
			const position = buffer.positions.get(id);
			const accepted = this.sequenceInEpoch(
				position === undefined ? undefined : buffer.latest.get(position),
				buffer.epoch,
			);
			if (accepted !== null && accepted > before && completed > accepted) return true;
			// 用户回显也可能同 ID 更新；结束之后的快照更新不能抹掉已知的首次回显顺序。
			return buffer.changes.some((change) => {
				const sequence = this.sequenceInEpoch(change.cursor, buffer.epoch);
				return change.event.event_id === id && sequence !== null && sequence > before && sequence < completed;
			});
		});
	}

	private entriesOf(buffer: EventBuffer): EventEntry[] {
		return buffer.events.map((event, index) => {
			const transport = transportPosition(buffer.latest.get(index));
			return {
				identity: event.event_id || stableEventId(event),
				event,
				sequence: index + 1,
				updated: transport?.sequence ?? index + 1,
				transport,
				firstTransport: transport,
			};
		});
	}

	private overlayOf(turn: AcceptedTurn): OptimisticOverlay {
		return {
			message: {
				id: `accepted:${turn.sequence}`,
				role: "user",
				parts: [],
				status: "pending",
				...(turn.clientMessageId ? { clientMessageId: turn.clientMessageId } : {}),
			},
			generation: turn.sequence,
			after: turn.after,
			knownUserIds: turn.knownUserIds,
			providerEventIds: new Set(turn.eventIds),
			sequence: turn.sequence,
		};
	}

	private statusOfPhase(phase: TurnPhase): SessionRuntimeStatus {
		if (phase === "running" || phase === "stopping") return "running";
		if (phase === "requires_action") return "requires_action";
		if (phase === "failed") return "failed";
		return "idle";
	}

	/**
	 * 由完整账本和受理中的回合共同推导状态。旧 idle 到达较早不会改变 pending turn；
	 * 只有能证明本轮用户回显及主状态终态的证据才允许清除它。
	 */
	project(buffer: EventBuffer, turn: AcceptedTurn | undefined): { status: SessionRuntimeStatus; finished: boolean } {
		const finished = turn
			? this.requestFinished(
					buffer.events,
					buffer.latestStatus,
					{
						event_ids: turn.eventIds.length ? JSON.stringify(turn.eventIds) : null,
						previous_status: turn.previousStatus,
					},
					buffer,
				)
			: false;
		const projected = projectPhase(this.entriesOf(buffer), turn && !finished ? [this.overlayOf(turn)] : []);
		const approvals = deriveApprovalState(buffer.events, buffer.latestStatus);
		return {
			status: approvals.requires_action ? "requires_action" : this.statusOfPhase(projected.phase),
			finished,
		};
	}
}
