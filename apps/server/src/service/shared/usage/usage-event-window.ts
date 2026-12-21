import { KitError, type SessionEvent } from "@openagentkit/sdk/protocol";
import { z } from "zod";
import type { ProviderGateway } from "../../../gateway/types.ts";

const instant = z.iso.datetime({ offset: true });

interface WindowTarget {
	type: "model_request_end" | "session_status";
	include?: (event: SessionEvent) => boolean;
	visit: (event: SessionEvent, at: Date) => void;
}

/** Token 与时长分别读取事件，各自的固定时间窗内全部分页共享一个超时预算。 */
export class UsageEventWindow {
	constructor(
		private readonly gateway: Pick<ProviderGateway, "listEvents">,
		private readonly timeoutMs: number,
	) {}

	time(value: string | undefined): Date {
		const parsed = instant.safeParse(value);
		if (!parsed.success || !Number.isFinite(Date.parse(parsed.data)))
			throw new KitError("provider_error", "用量时间无效");
		return new Date(parsed.data);
	}

	private visitPage(events: SessionEvent[], from: Date, to: Date, target: WindowTarget) {
		for (const event of events) {
			if (event.type !== target.type || (target.include && !target.include(event))) continue;
			const at = this.time(event.created_at);
			if (at >= from && at < to) target.visit(event, at);
		}
	}

	async read(sessionId: string, fromInclusive: string, toExclusive: string, target: WindowTarget) {
		const from = this.time(fromInclusive);
		const to = this.time(toExclusive);
		if (from > to) throw new KitError("provider_error", "用量查询时间范围无效");
		if (from.getTime() === to.getTime()) return;

		const cursors = new Set<string>();
		const controller = new AbortController();
		const options = {
			types: [target.type],
			createdAtGte: from.toISOString(),
			createdAtLt: to.toISOString(),
			limit: 100,
			signal: controller.signal,
		};
		const expired = new KitError("provider_error", "用量查询超时，请稍后重试", { retryable: true });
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
				this.visitPage(page.events, from, to, target);
				if (Date.now() >= deadline) throw expired;
				// SDK 可能在本地按类型过滤，空页不代表窗口结束。
				const token = page.next_page_token;
				if (token === null) return;
				if (!token?.trim() || cursors.has(token)) throw new KitError("provider_error", "用量分页游标无效");
				cursors.add(token);
				pageToken = token;
			}
		} finally {
			clearTimeout(timer);
		}
	}
}
