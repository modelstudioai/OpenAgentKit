import { createHash } from "node:crypto";
import { eventDataOf, KitError, type SessionEvent, SessionUsageSchema } from "@openagentkit/sdk/protocol";
import { z } from "zod";
import type { ProviderGateway } from "../../../gateway/types.ts";
import { beijingDay } from "../../../utils/usage-calendar.ts";

/** 只提取计量所需的数值、发生时间和幂等摘要，不保存事件原文。 */
export type UsageCharge = {
	key: string;
	day: string;
	input: number;
	output: number;
	occurredAt: string;
};

const instant = z.iso.datetime({ offset: true });
const counters = SessionUsageSchema.pick({ input_tokens: true, output_tokens: true }).required();

/** 实时事件与历史补采使用同一套计量规则。一次历史窗口只有在完整分页后才能推进进度。 */
export class UsageEventsService {
	constructor(
		private readonly gateway: Pick<ProviderGateway, "listEvents">,
		private readonly timeoutMs: number,
	) {}

	private time(value: string | undefined): Date {
		const parsed = instant.safeParse(value);
		if (!parsed.success || !Number.isFinite(Date.parse(parsed.data)))
			throw new KitError("provider_error", "模型用量时间无效");
		return new Date(parsed.data);
	}

	parse(sessionId: string, event: SessionEvent): UsageCharge {
		return this.charge(sessionId, event, this.time(event.created_at));
	}

	private charge(sessionId: string, event: SessionEvent, at: Date): UsageCharge {
		const id = event.event_id;
		if (event.type !== "model_request_end" || !id?.trim() || id.startsWith("synthetic:") || id.startsWith("transport:"))
			throw new KitError("provider_error", "模型用量事件身份无效");
		const result = counters.safeParse(eventDataOf(event));
		if (!result.success || !Number.isSafeInteger(result.data.input_tokens + result.data.output_tokens))
			throw new KitError("provider_error", "模型用量计数无效");
		return {
			key: createHash("sha256")
				.update(JSON.stringify([sessionId, id]))
				.digest("hex"),
			day: beijingDay(at),
			input: result.data.input_tokens,
			output: result.data.output_tokens,
			occurredAt: at.toISOString(),
		};
	}

	private appendPage(
		sessionId: string,
		charges: Map<string, UsageCharge>,
		events: SessionEvent[],
		from: Date,
		to: Date,
	) {
		for (const event of events) {
			if (event.type !== "model_request_end") continue;
			const at = this.time(event.created_at);
			if (at < from || at >= to) continue;
			const item = this.charge(sessionId, event, at);
			const prior = charges.get(item.key);
			if (prior && (prior.input !== item.input || prior.output !== item.output || prior.occurredAt !== item.occurredAt))
				throw new KitError("provider_error", "同一模型调用的用量记录冲突");
			charges.set(item.key, item);
		}
	}

	async read(sessionId: string, fromInclusive: string, toExclusive: string): Promise<UsageCharge[]> {
		const from = this.time(fromInclusive);
		const to = this.time(toExclusive);
		if (from > to) throw new KitError("provider_error", "模型用量查询时间范围无效");
		if (from.getTime() === to.getTime()) return [];

		const charges = new Map<string, UsageCharge>();
		const cursors = new Set<string>();
		const controller = new AbortController();
		const options = {
			types: ["model_request_end"],
			createdAtGte: from.toISOString(),
			createdAtLt: to.toISOString(),
			limit: 100,
			signal: controller.signal,
		};
		const expired = new KitError("provider_error", "模型用量查询超时，请稍后重试", { retryable: true });
		const deadline = Date.now() + this.timeoutMs;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(() => {
				controller.abort(expired);
				reject(expired);
			}, this.timeoutMs);
		});
		try {
			let pageToken: string | undefined;
			for (;;) {
				if (Date.now() >= deadline) throw expired;
				const page = await Promise.race([this.gateway.listEvents(sessionId, { ...options, pageToken }), timeout]);
				this.appendPage(sessionId, charges, page.events, from, to);
				if (Date.now() >= deadline) throw expired;
				// SDK 可能在本地按类型过滤，空页不代表窗口结束。
				const token = page.next_page_token;
				if (token === null) return [...charges.values()];
				if (!token?.trim() || cursors.has(token)) throw new KitError("provider_error", "模型用量分页游标无效");
				cursors.add(token);
				pageToken = token;
			}
		} finally {
			clearTimeout(timer);
		}
	}
}
