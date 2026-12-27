import { isMainTurnEnd, isProviderRunning, type SessionEvent, threadIdOf } from "@openagentkit/sdk/protocol";
import type { SessionRuntimeService } from "../session/session-runtime.ts";

type Receipt = { request_key: string; event_ids: string | null; previous_status: string | null; created_at: string };
type History = {
	progress: ReturnType<SessionRuntimeService["queueProgress"]>;
	events: SessionEvent[];
	end?: string;
	delta: { tokenDelta: number; secondsDelta: number };
};
export type SampledBoundary = { end: string; tokens: boolean; active_seconds: boolean; noNewTurn?: boolean };

/** 已撤回或确实随原轮完成的输入不触发换月。保留 next_turn 的引导还要核对主轮区间。 */
function noNewTurn(input: SessionEvent | undefined, marker: unknown[], history: History) {
	if (!input?.event_id || threadIdOf(input)) return false;
	if (input.metadata?.ma_delivery === "canceled") return true;
	if (input.metadata?.ma_delivery === "pending" || typeof marker[1] !== "string" || !isProviderRunning(marker[1]))
		return false;
	if (input.metadata?.kit_delivery === "steer") return true;
	if (input.metadata?.event_status !== "completed" || input.metadata?.kit_delivery !== "next_turn") return false;
	const { events, progress } = history;
	const start = events.findIndex((item) => item.event_id === marker[0]);
	const index = progress.positions.get(input.event_id);
	return start >= 0 && index !== undefined && index > start && !events.slice(start, index).some(isMainTurnEnd);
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

/** 共享模版只读预览和成员入账使用相同分界。只保留终态标识和可用维度，不保留 Provider 事件。 */
export class QueueObservation {
	/** settled 只表示执行结束。仅在已确认无新轮且已采齐两个维度时免去跨月核对。 */
	static needsAccounting(request: Pick<Receipt, "previous_status" | "request_key"> & { status: string }) {
		if (request.status !== "settled" || !request.request_key.startsWith("inbox:")) return true;
		const marker = JSON.parse(request.previous_status ?? "[]") as unknown[];
		const boundary = marker[4] as SampledBoundary | undefined;
		return !boundary?.noNewTurn || !boundary.tokens || !boundary.active_seconds;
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
			const needsInput = missing || advancedPastBoundary(history, boundary);
			if (!ids.length) return needsInput;
			return ids.some((id) => {
				const waiting = unresolved(inputs.get(id), missing && (positions.get(id) ?? Infinity) < missingAfter);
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
					noNewTurn: ids.length > 0 && ids.every((id) => noNewTurn(inputs.get(id), marker, history)),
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
