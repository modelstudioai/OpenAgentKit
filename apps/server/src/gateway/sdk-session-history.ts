import { KitError, type SessionEvent } from "@openagentkit/sdk/protocol";
import { listSessionEvents, type ProjectRuntimeContext, type ProviderSessionEvent } from "@openagentpack/sdk";
import { sessionEventError } from "./session-event-error.ts";
import type { ProviderGateway } from "./types.ts";

export function createSdkHistoryReader(
	context: () => Promise<ProjectRuntimeContext>,
	project: (event: ProviderSessionEvent) => SessionEvent,
): ProviderGateway["listEvents"] {
	return async (sessionId, options = {}) => {
		try {
			const page = await listSessionEvents(await context(), sessionId, {
				event_format: "snapshot",
				order: "asc",
				page_token: options.pageToken,
				signal: options.signal,
				after_id: options.afterId,
				limit: options.limit,
			});
			if (page.has_more && !page.next_page) throw new KitError("provider_error", "事件历史缺少下一页游标");
			return { events: page.events.map(project), next_page_token: page.next_page ?? null };
		} catch (error) {
			options.signal?.throwIfAborted();
			if (error instanceof Error && error.name === "AbortError") throw error;
			throw sessionEventError(error, {
				transient: "查询会话历史暂时失败，请稍后重试",
				permanent: "上游拒绝查询会话历史或协议不兼容",
			});
		}
	};
}
