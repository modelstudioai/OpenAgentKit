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
	return beforeMissingTurn && input.metadata?.kit_delivery === "next_turn" && input.metadata.ma_delivery !== "canceled";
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
		// 只看本次受理之后缺少输入的轮次，不能因更早的残缺历史阻塞后续排队。
		const positions = new Map(events.map((event, index) => [event.event_id, index]));
		const missingAfter = positions.get(progress.missingInputAfter ?? "") ?? -1;
		let sampled: SampledBoundary | undefined;
		for (const request of requests) {
			const ids = JSON.parse(request.event_ids ?? "[]") as string[];
			const started = ids.find((id) => progress.starts.has(id));
			const marker = JSON.parse(request.previous_status ?? "[]") as [string?, ...unknown[]];
			const boundary = marker[4] as SampledBoundary | undefined;
			if (!started) {
				this.unstarted.push(request);
				const missing = missingAfter >= (positions.get(marker[0] ?? "") ?? 0);
				const incomplete = progress.awaitingInput || missing || advancedPastBoundary(history, boundary);
				this.incomplete ||= ids.some((id) => {
					const input = inputs.get(id);
					const waiting = unresolved(input, missing && (positions.get(id) ?? Infinity) < missingAfter);
					return id === progress.awaitingRun || (waiting && incomplete);
				});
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
