import { createHash } from "node:crypto";
import { eventDataOf, KitError, type SessionEvent, SessionUsageSchema } from "@openagentkit/sdk/protocol";
import type { ProviderGateway } from "../../../gateway/types.ts";
import { beijingDay } from "../../../utils/usage-calendar.ts";
import { UsageEventWindow } from "./usage-event-window.ts";

/** 只提取计量所需的数值、发生时间和幂等摘要，不保存事件原文。 */
export type UsageCharge = {
	key: string;
	day: string;
	input: number;
	output: number;
	occurredAt: string;
};

const counters = SessionUsageSchema.pick({ input_tokens: true, output_tokens: true }).required();

/** 实时事件与历史补采使用同一套计量规则。一次历史窗口只有在完整分页后才能推进进度。 */
export class UsageEventsService {
	private readonly window: UsageEventWindow;
	constructor(gateway: Pick<ProviderGateway, "listEvents">, timeoutMs: number) {
		this.window = new UsageEventWindow(gateway, timeoutMs);
	}

	parse(sessionId: string, event: SessionEvent): UsageCharge {
		return this.charge(sessionId, event, this.window.time(event.created_at));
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

	async read(sessionId: string, fromInclusive: string, toExclusive: string): Promise<UsageCharge[]> {
		const charges = new Map<string, UsageCharge>();
		await this.window.read(sessionId, fromInclusive, toExclusive, {
			type: "model_request_end",
			visit: (event, at) => {
				const item = this.charge(sessionId, event, at);
				const prior = charges.get(item.key);
				if (
					prior &&
					(prior.input !== item.input || prior.output !== item.output || prior.occurredAt !== item.occurredAt)
				)
					throw new KitError("provider_error", "同一模型调用的用量记录冲突");
				charges.set(item.key, item);
			},
		});
		return [...charges.values()];
	}
}
