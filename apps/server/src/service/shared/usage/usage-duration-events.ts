import { createHash } from "node:crypto";
import {
	deriveApprovalState,
	eventDataOf,
	KitError,
	type SessionEvent,
	sessionStatusOf,
} from "@openagentkit/sdk/protocol";
import { z } from "zod";
import type { ProviderGateway } from "../../../gateway/types.ts";
import { beijingDay, nextBeijingMidnight } from "../../../utils/usage-calendar.ts";
import { UsageEventWindow } from "./usage-event-window.ts";

export interface DurationSegment {
	key: string;
	startMs: number;
	endMs: number;
	runtimeMs: number;
}

// 账期键为北京时间 YYYY-MM-DD，限制在四位年份和可精确表达的整数范围。
const timestamp = z.int().nonnegative().max(Date.parse("9999-12-31T23:59:59.999+08:00"));
const turnUsage = z.object({
	runtime_start_ms: timestamp,
	runtime_end_ms: timestamp,
	runtime_ms: z.int().nonnegative(),
});

function settles(event: SessionEvent) {
	const status = sessionStatusOf(event);
	return status === "idle" || status === "terminated";
}

/** 只消费会话汇总的运行段；审批、重调度等等待期间不从状态时间戳推算时长。 */
export class UsageDurationEventsService {
	private readonly window: UsageEventWindow;

	constructor(gateway: Pick<ProviderGateway, "listEvents">, timeoutMs: number) {
		this.window = new UsageEventWindow(gateway, timeoutMs);
	}

	parse(sessionId: string, event: SessionEvent): DurationSegment | null {
		if (!settles(event)) return null;
		const parsed = turnUsage.safeParse(eventDataOf(event)?.turn_usage);
		if (!parsed.success) return null;
		const { runtime_start_ms: startMs, runtime_end_ms: endMs, runtime_ms: runtimeMs } = parsed.data;
		if (endMs - startMs !== runtimeMs) return null;
		// 同一运行段在实时和历史中可能有不同的事件身份。
		const key = createHash("sha256")
			.update(JSON.stringify([sessionId, startMs, endMs]))
			.digest("hex");
		return { key, startMs, endMs, runtimeMs };
	}

	/** 按 [开始, 结束) 拆分，保留整数毫秒直到账本汇总。 */
	split(segment: DurationSegment): Map<string, number> {
		const days = new Map<string, number>();
		let current = segment.startMs;
		while (current < segment.endMs) {
			const at = new Date(current);
			const until = Math.min(Date.parse(nextBeijingMidnight(at)), segment.endMs);
			days.set(beijingDay(at), until - current);
			current = until;
		}
		return days;
	}

	async read(sessionId: string, fromInclusive: string, toExclusive: string) {
		const found = new Map<string, DurationSegment>();
		// 缺失时间只定位未取到明细的状态事件，不用于推算运行区间。
		const missing = new Map<string, number>();
		const resolved = new Set<string>();
		let latest: SessionEvent | undefined;
		await this.window.read(sessionId, fromInclusive, toExclusive, {
			type: "session_status",
			include: settles,
			visit: (event, at) => {
				if (!latest || at.getTime() >= Date.parse(latest.created_at!)) latest = event;
				const segment = this.parse(sessionId, event);
				// 重叠分页可能先返回缺字段的快照，再返回同一状态的完整快照，顺序也可能相反。
				const identity = JSON.stringify([event.event_id, at.getTime()]);
				if (segment) {
					found.set(segment.key, segment);
					resolved.add(identity);
					missing.delete(identity);
				} else if (!resolved.has(identity)) missing.set(identity, at.getTime());
			},
		});
		const segments = [...found.values()].sort((a, b) => a.startMs - b.startMs);
		let previousEnd = 0;
		for (const segment of segments) {
			if (segment.startMs < previousEnd) throw new KitError("provider_error", "同一会话的运行段存在重叠");
			previousEnd = segment.endMs;
		}
		const state = deriveApprovalState([], latest);
		const waiting =
			state.batch_id && state.pending_call_ids.length
				? { batch: state.batch_id, pending: state.pending_call_ids }
				: undefined;
		return { segments, missing: [...missing.values()], waiting };
	}
}
