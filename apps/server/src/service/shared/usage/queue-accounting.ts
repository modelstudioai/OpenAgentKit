import type { SessionEvent } from "@openagentkit/sdk/protocol";
import type { SessionRuntimeService } from "../session/session-runtime.ts";

type Receipt = { request_key: string; event_ids: string | null; previous_status: string | null; created_at: string };
type History = {
	progress: ReturnType<SessionRuntimeService["queueProgress"]>;
	events: SessionEvent[];
	end?: string;
};
export type SampledBoundary = { end: string; tokens: boolean; active_seconds: boolean };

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
		let sampled: SampledBoundary | undefined;
		for (const request of requests) {
			const ids = JSON.parse(request.event_ids ?? "[]") as string[];
			const started = ids.find((id) => progress.starts.has(id));
			const boundary = JSON.parse(request.previous_status ?? "[]")[4] as SampledBoundary | undefined;
			if (!started) {
				this.unstarted.push(request);
				const missing = !!boundary?.end && boundary.end === progress.missingInputAfter;
				this.incomplete ||= ids.some((id) => {
					const input = inputs.get(id);
					const waiting = !input || input.metadata?.ma_delivery === "pending";
					return id === progress.awaitingRun || (waiting && (progress.awaitingInput || missing));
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
			tokens: next.tokensKnown && (next.tokenDelta === 0 || this.sampled?.tokens === true),
			active_seconds: next.secondsKnown && (next.secondsDelta === 0 || this.sampled?.active_seconds === true),
		};
	}
}
