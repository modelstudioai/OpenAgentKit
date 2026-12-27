import { isDeepStrictEqual } from "node:util";
import { Inject, Injectable } from "@nestjs/common";
import {
	deriveApprovalState,
	isMainTurnEnd,
	isProviderRunning,
	KitError,
	mergeEventSnapshots,
	reconcileUnorderedSnapshot,
	type SessionEvent,
	sameSnapshot,
	sessionStatusOf,
	snapshotConflict,
	threadIdOf,
} from "@openagentkit/sdk/protocol";
import type { ProviderGateway } from "../../../gateway/types.ts";
import type { EventBufferRegistry } from "../../../utils/event-buffer.ts";
import { KIT_PROVIDER_GATEWAY } from "../../../utils/injection-tokens.ts";

const isMainStatus = (event: SessionEvent) => event.type === "session_status" && !threadIdOf(event);
const isMainUser = (event: SessionEvent) => event.type === "message" && event.role === "user" && !threadIdOf(event);
const unmarkedQueueInput = (event: SessionEvent) =>
	isMainUser(event) && event.metadata?.kit_delivery === "next_turn" && event.metadata.ma_delivery == null;
const isApprovalEvent = (event: SessionEvent) =>
	isMainStatus(event) || event.type === "tool_approval_request" || event.type === "tool_approval_response";

function latestApprovalStatus(
	history: SessionEvent[],
	before: SessionEvent[],
	live: SessionEvent[],
	latestBefore?: SessionEvent,
) {
	const beforeIds = new Set(before.map((event) => event.event_id));
	const statuses = history.filter(isMainStatus);
	const newStatuses = statuses.filter((event) => !beforeIds.has(event.event_id));
	const latestLive = live.findLast(isMainStatus);
	if (!newStatuses.length) return latestLive ?? latestBefore ?? statuses.at(-1);
	// 新历史状态须在所有已知状态之后，不能将漏回放的旧身份提升为当前状态。
	const firstNew = statuses.findIndex((event) => !beforeIds.has(event.event_id));
	if (statuses.slice(firstNew).some((event) => beforeIds.has(event.event_id))) throw snapshotConflict();
	const newest = newStatuses.at(-1)!;
	if (latestLive && latestLive.event_id !== newest.event_id) throw snapshotConflict();
	return newest;
}

/** 审批可以先于 running 到达。按主用户消息划分不同轮次，相同批次和调用标识不得继承旧决定。 */
function approvalTimeline(history: SessionEvent[], versions: Map<string, SessionEvent>) {
	const ordered: SessionEvent[] = [];
	for (const event of history) {
		if (isMainUser(event)) ordered.push(event);
		else if (event.event_id && versions.has(event.event_id)) {
			ordered.push(versions.get(event.event_id)!);
			versions.delete(event.event_id);
		}
	}
	return ordered.concat([...versions.values()]);
}

function laterRun(previous: SessionEvent, current: SessionEvent) {
	return (
		Date.parse(previous.created_at ?? "") < Date.parse(current.created_at ?? "") &&
		isDeepStrictEqual({ ...previous, created_at: current.created_at }, current)
	);
}

/** 历史可以保留两轮同 ID 的 running，而实时缓存只存最新值。仅时间戳前进、其他内容完全
 * 一致且中间有独立主轮终态时才收束旧值。当前轮仍按原规则和实时快照逐项核对。 */
function latestRunningSnapshots(history: SessionEvent[]) {
	const starts = new Map<string, number>();
	const superseded = new Set<number>();
	let boundary = -1;
	for (const [index, event] of history.entries()) {
		const id = event.event_id;
		if (!id || !isMainStatus(event)) continue;
		if (isMainTurnEnd(event)) boundary = index;
		if (!isProviderRunning(sessionStatusOf(event))) {
			starts.delete(id);
			continue;
		}
		const prior = starts.get(id);
		if (prior !== undefined && prior < boundary && laterRun(history[prior]!, event)) superseded.add(prior);
		starts.set(id, index);
	}
	return superseded.size ? history.filter((_, index) => !superseded.has(index)) : history;
}

function reconcileApprovalHistory(
	history: SessionEvent[],
	before: SessionEvent[],
	live: SessionEvent[],
	latestBefore?: SessionEvent,
) {
	const historyEvents = history.filter(isApprovalEvent);
	const historicalIds = new Set(historyEvents.map((event) => event.event_id));
	if (before.some((event) => !event.event_id || !historicalIds.has(event.event_id))) throw snapshotConflict();
	const versions = new Map<string, SessionEvent[]>();
	const events = new Map<string, SessionEvent>();
	for (const event of [...before, ...live]) {
		if (!event.event_id) throw snapshotConflict();
		const known = versions.get(event.event_id) ?? [];
		known.push(event);
		versions.set(event.event_id, known);
		events.set(event.event_id, mergeEventSnapshots(events.get(event.event_id), event));
	}
	for (const event of historyEvents) {
		if (!event.event_id) throw snapshotConflict();
		const known = events.get(event.event_id);
		// 历史重现已观察过的快照时，保留同一 SSE 连接上可证实的后续更新。
		if (known && versions.get(event.event_id)?.some((version) => sameSnapshot(version, event))) continue;
		events.set(event.event_id, known ? reconcileUnorderedSnapshot(known, event) : event);
	}

	const latest = latestApprovalStatus(historyEvents, before, live, latestBefore);
	const latestStatus = latest?.event_id ? events.get(latest.event_id) : latest;
	return { approvals: deriveApprovalState(approvalTimeline(history, events), latestStatus), latestStatus };
}

@Injectable()
export class SessionHistoryService {
	constructor(@Inject(KIT_PROVIDER_GATEWAY) private readonly gateway: ProviderGateway) {}

	/** 部分历史只保留 kit_delivery=next_turn，须用实际等待队列核对尚未投递的事件。 */
	async waitingInputs(sessionId: string, events: SessionEvent[], accepted?: ReadonlySet<string>) {
		const candidate = events.some((event) => {
			if (!event.event_id || (accepted && !accepted.has(event.event_id))) return false;
			// 只有本会话受理的 Inbox 事件可以在两种投递标记都丢失时触发核对。
			return (
				unmarkedQueueInput(event) ||
				(accepted && isMainUser(event) && !event.metadata?.kit_delivery && event.metadata?.ma_delivery == null)
			);
		});
		if (!candidate || !this.gateway.inbox) return;
		const { items } = await this.gateway.inbox(sessionId);
		return new Set(items.map((item) => item.event_id));
	}

	/** 只为活动会话的可写成员补齐等待标记。队列核对失败时仍能读取原快照，写入另行复核。 */
	async markWaitingInputs(sessionId: string, events: SessionEvent[], timeoutMs: number) {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const pending = await Promise.race([
				this.waitingInputs(sessionId, events),
				new Promise<undefined>((resolve) => {
					timer = setTimeout(() => resolve(undefined), timeoutMs);
					timer.unref();
				}),
			]);
			if (!pending?.size) return events;
			return events.map((event) =>
				event.event_id && pending.has(event.event_id) && unmarkedQueueInput(event)
					? { ...event, metadata: { ...event.metadata, ma_delivery: "pending" } }
					: event,
			);
		} catch {
			return events;
		} finally {
			clearTimeout(timer);
		}
	}

	/** 历史必须完整分页；游标是 Provider 返回的不透明字符串。 */
	async readSessionHistory(sessionId: string, signal?: AbortSignal) {
		const events: SessionEvent[] = [];
		const cursors = new Set<string>();
		let pageToken: string | undefined;
		do {
			if (signal?.aborted) throw new DOMException("已取消", "AbortError");
			const page = await this.gateway.listEvents(sessionId, {
				limit: 100,
				...(pageToken ? { pageToken } : {}),
				...(signal ? { signal } : {}),
			});
			events.push(...page.events);
			pageToken = page.next_page_token ?? undefined;
			if (pageToken && cursors.has(pageToken)) throw new KitError("provider_error", "事件分页游标重复");
			if (pageToken) cursors.add(pageToken);
		} while (pageToken);
		return events;
	}

	/** 查询不修改共享缓存；保留查询前已知的更新次序，并协调查询期间的实时变化。 */
	async readApprovalSnapshot(sessionId: string, buffers: EventBufferRegistry, signal?: AbortSignal) {
		if (signal?.aborted) throw new DOMException("已取消", "AbortError");
		const buffer = buffers.get(sessionId);
		const before = buffer?.events.filter(isApprovalEvent) ?? [];
		const latestBefore = buffer?.latestStatus;
		const live: SessionEvent[] = [];
		let bytes = 0;
		let overflow = false;
		const unsubscribe = buffers.subscribe(sessionId, (change) => {
			if (signal?.aborted || !change || overflow || !isApprovalEvent(change.event)) return;
			bytes += new TextEncoder().encode(JSON.stringify(change.event)).byteLength;
			if (live.length >= 1024 || bytes > 8 * 1024 * 1024) {
				overflow = true;
				return;
			}
			live.push(change.event);
		});
		let rejectAbort: ((reason: unknown) => void) | undefined;
		const aborted = signal
			? new Promise<never>((_, reject) => {
					rejectAbort = reject;
				})
			: undefined;
		const onAbort = () => {
			// 即使 Provider 忽略 signal，也立即释放共享缓存监听及本地等待。
			unsubscribe();
			rejectAbort?.(new DOMException("已取消", "AbortError"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		if (signal?.aborted) onAbort();
		try {
			const pending = this.readSessionHistory(sessionId, signal);
			const history = await (aborted ? Promise.race([pending, aborted]) : pending);
			if (signal?.aborted) throw new DOMException("已取消", "AbortError");
			if (overflow) throw new KitError("provider_error", "审批刷新期间事件过多，请重新查询", { retryable: true });
			return {
				...reconcileApprovalHistory(latestRunningSnapshots(history), before, live, latestBefore),
				events: history,
			};
		} finally {
			signal?.removeEventListener("abort", onAbort);
			unsubscribe();
		}
	}
}
