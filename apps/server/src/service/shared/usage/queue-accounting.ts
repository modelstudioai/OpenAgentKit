import type { SessionEvent } from "@openagentkit/sdk/protocol";
import type { SessionRuntimeService } from "../session/session-runtime.ts";

type Receipt = { request_key: string; event_ids: string | null; previous_status: string | null; created_at: string };
type History = {
	progress: ReturnType<SessionRuntimeService["queueProgress"]>;
	events: SessionEvent[];
	end?: string;
	delta: { tokenDelta: number; secondsDelta: number };
};
export type SampledBoundary = { end: string; tokens: boolean; active_seconds: boolean };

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
	readonly month?: string;
	readonly intermediate: string[];
	readonly sampled?: SampledBoundary;
	readonly unstarted: Receipt[] = [];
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
		const inputs = new Map(events.filter((event) => event.role === "user").map((event) => [event.event_id, event]));
		const positions = new Map(events.map((event, index) => [event.event_id, index]));
		const missingAfter = progress.missingInputAfter;
		const incomplete = (ids: string[], previousEnd?: string | null, boundary?: SampledBoundary) => {
			// 缺失段从原轮结束后才算。旧回执可凭分月采样定位，不能按可能复用的 running ID 排除缺失段。
			const sampledAt = positions.get(boundary?.end ?? "");
			const missing =
				sampledAt !== undefined ? missingAfter >= sampledAt : missingAfter > (positions.get(previousEnd ?? "") ?? -1);
			const needsInput = missing || advancedPastBoundary(history, boundary);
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
			const previousEnd = marker[5] as string | null | undefined;
			if (!started) {
				this.unstarted.push(request);
				this.incomplete ||= incomplete(ids, previousEnd, boundary);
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
