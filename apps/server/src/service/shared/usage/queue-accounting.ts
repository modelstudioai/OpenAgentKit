import { isMainTurnEnd, isProviderRunning, type SessionEvent, threadIdOf } from "@openagentkit/sdk/protocol";
import type { SessionRuntimeService } from "../session/session-runtime.ts";

type Receipt = { request_key: string; event_ids: string | null; previous_status: string | null; created_at: string };
type History = {
	progress: ReturnType<SessionRuntimeService["queueProgress"]>;
	events: SessionEvent[];
	end?: string;
	delta: { tokenDelta: number; secondsDelta: number };
};
export type SampledBoundary = { end: string; tokens: boolean; active_seconds: boolean; confirmedNoNewTurn?: boolean };

/** 原位的 completed 可能只是等待快照，出队后仍须等新一轮历史或明确的同轮证据。 */
function noNewTurn(input: SessionEvent | undefined, marker: unknown[]) {
	if (!input?.event_id || threadIdOf(input)) return false;
	if (input.metadata?.ma_delivery === "canceled") return true;
	if (marker[7] === "turn_unconfirmed") return false;
	return (
		input.metadata?.ma_delivery !== "pending" &&
		input.metadata?.kit_delivery === "steer" &&
		typeof marker[1] === "string" &&
		isProviderRunning(marker[1])
	);
}

/** 详情先返回下一轮累计，而历史仍停在已采样的旧 idle，不能覆盖原分界。 */
function advancedPastBoundary({ end, delta }: History, boundary?: SampledBoundary) {
	if (!boundary || boundary.end !== end) return false;
	return (boundary.tokens && delta.tokenDelta > 0) || (boundary.active_seconds && delta.secondsDelta > 0);
}

function unresolved(input: SessionEvent | undefined, beforeMissingTurn: boolean) {
	if (!input || input.metadata?.ma_delivery === "pending") return true;
	// 排队回显若仍落在旧轮，后续恰有一个缺少用户输入的独立运行，无法证明这是同轮引导。
	return beforeMissingTurn && input.metadata?.kit_delivery !== "steer" && input.metadata?.ma_delivery !== "canceled";
}

function applyDelivery(event: SessionEvent, marker: unknown[], active: ReadonlySet<string>): SessionEvent {
	const action = marker[7];
	const metadata = event.metadata;
	if (metadata?.ma_delivery === "canceled" || metadata?.ma_delivery === "pending") return event;
	if (action === "withdraw") return { ...event, metadata: { ...metadata, ma_delivery: "canceled" } };
	if (action === "steer") return { ...event, metadata: { ...metadata, kit_delivery: "steer" } };
	// kit_delivery 来自请求。回执跨轮后按主输入判断轮次，兼容仅有状态 ID 的旧记录。
	const original = marker[6] ?? marker[0];
	if (
		action === "turn_unconfirmed" &&
		metadata?.kit_delivery === "steer" &&
		(typeof original !== "string" || !active.has(original))
	) {
		return { ...event, metadata: { ...metadata, kit_delivery: "next_turn" } };
	}
	return event;
}

/** 共享模版只读预览和成员入账使用相同分界。只保留终态标识和可用维度，不保留 Provider 事件。 */
export class QueueObservation {
	/** 第八项记录本机确认的投递方式。只在计量快照上补证，绝不改写历史和 SSE。 */
	static deliveryEvents(
		events: SessionEvent[],
		requests: Pick<Receipt, "request_key" | "event_ids" | "previous_status">[],
	) {
		const actions = new Map<string, unknown[]>();
		for (const request of requests) {
			if (!request.request_key.startsWith("inbox:")) continue;
			const [id] = JSON.parse(request.event_ids ?? "[]") as string[];
			if (id) actions.set(id, JSON.parse(request.previous_status ?? "[]"));
		}
		const accepted = new Set(actions.keys());
		const active = new Set<string>();
		const delivered = events.map((event) => {
			if (threadIdOf(event)) return event;
			if (isMainTurnEnd(event)) active.clear();
			if (!event.event_id) return event;
			const user = event.type === "message" && event.role === "user";
			if (user || event.type === "session_status") active.add(event.event_id);
			const marker = user && actions.get(event.event_id);
			return marker ? applyDelivery(event, marker, active) : event;
		});
		return { accepted, delivered };
	}

	/** settled 只表示执行结束。仅在已确认无新轮且已采齐两个维度时免去跨月核对。 */
	static needsAccounting(request: Pick<Receipt, "previous_status" | "request_key"> & { status: string }) {
		if (request.status !== "settled" || !request.request_key.startsWith("inbox:")) return true;
		const marker = JSON.parse(request.previous_status ?? "[]") as unknown[];
		const boundary = marker[4] as SampledBoundary | undefined;
		// 旧 noNewTurn 可能只按快照位置推断，必须重新核对。
		return !boundary?.confirmedNoNewTurn || !boundary.tokens || !boundary.active_seconds;
	}

	readonly month?: string;
	readonly intermediate: string[];
	readonly sampled?: SampledBoundary;
	readonly unstarted: (Receipt & { noNewTurn: boolean })[] = [];
	readonly end?: string;
	readonly incomplete: boolean = false;
	readonly historyLost: boolean;

	constructor(requests: Receipt[], history?: History) {
		this.historyLost = !history;
		if (!history) {
			// 旧版已删除会话或上游先行删除后只剩快照。无法分摊的非零增量不能全部归入旧月。
			[this.month, ...this.intermediate] = new Set(requests.map((item) => item.created_at.slice(0, 7)));
			return;
		}
		const { progress, events, end } = history;
		this.end = end;
		const months = new Set<string>();
		const inputs = new Map(
			events.filter((event) => event.role === "user" && !threadIdOf(event)).map((event) => [event.event_id, event]),
		);
		const { positions, missingInputAfter: missingAfter } = progress;
		const incomplete = (ids: string[], marker: unknown[], boundary?: SampledBoundary) => {
			// 前一终态 ID 可能被原轮再次使用，历史甚至可能只留后一条。缺失段恰好从该 ID
			// 开始时，只有其后仍有受理前就看见的主输入，才能把缺失段排除在新轮之外。
			const sampledAt = boundary?.end ? positions.get(boundary.end) : undefined;
			const previousAt = typeof marker[5] === "string" ? positions.get(marker[5]) : undefined;
			const priorInput = typeof marker[6] === "string" ? positions.get(marker[6]) : undefined;
			const missing =
				missingAfter >= 0 &&
				(sampledAt !== undefined
					? missingAfter >= sampledAt
					: previousAt === undefined ||
						missingAfter > previousAt ||
						(missingAfter === previousAt && (priorInput === undefined || priorInput < missingAfter)));
			const advanced = advancedPastBoundary(history, boundary);
			const needsInput = missing || advanced;
			if (!ids.length) return needsInput;
			return ids.some((id) => {
				const waiting = unresolved(
					inputs.get(id),
					advanced || (missing && (positions.get(id) ?? Infinity) < missingAfter),
				);
				return progress.awaitingRun.has(id) || (waiting && needsInput);
			});
		};
		let sampled: SampledBoundary | undefined;
		for (const request of requests) {
			// 仅未决期间的普通新轮可能晚于账本月份。它有自己的受理月，不能替代前一轮的投递证据。
			if (request.request_key.startsWith("message:")) {
				months.add(request.created_at.slice(0, 7));
				continue;
			}
			const ids = JSON.parse(request.event_ids ?? "[]") as string[];
			const started = ids.find((id) => progress.starts.has(id));
			const marker = JSON.parse(request.previous_status ?? "[]") as unknown[];
			const boundary = marker[4] as SampledBoundary | undefined;
			if (!started) {
				this.unstarted.push({
					...request,
					noNewTurn: ids.length > 0 && ids.every((id) => noNewTurn(inputs.get(id), marker)),
				});
				this.incomplete ||= incomplete(ids, marker, boundary);
				continue;
			}
			months.add(request.created_at.slice(0, 7));
			if (boundary?.end && boundary.end === progress.starts.get(started)) sampled = boundary;
		}
		// 收据按受理时间倒序排列。一次跨过多个月份无法凭单个采样拆分。
		[this.month, ...this.intermediate] = months;
		if (!this.intermediate.length) this.sampled = sampled;
	}

	monthlyAvailability(next: { tokensKnown: boolean; secondsKnown: boolean; tokenDelta: number; secondsDelta: number }) {
		return {
			// 本轮读数暂缺不会抹去前轮已采样的分界。本次能否准入仍由实际读数独立决定。
			tokens: this.sampled?.tokens === true || (next.tokensKnown && next.tokenDelta === 0),
			active_seconds: this.sampled?.active_seconds === true || (next.secondsKnown && next.secondsDelta === 0),
		};
	}
}
