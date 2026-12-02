import { KitError, type SessionEvent } from "@openagentkit/sdk/protocol";
import type { ProviderSessionEvent } from "@openagentpack/sdk";
import { toContractEvent } from "../gateway/sdk.ts";
import type { ProviderGateway } from "../gateway/types.ts";
import type { SessionMessageJobStore } from "../store/session-message-jobs.ts";
import { decodeMessageCursor, encodeMessageCursor, type SessionMessageStore } from "../store/session-messages.ts";
import type { SessionReplica } from "../store/sessions.ts";
import type { SessionMessageSync } from "./session-message-sync.ts";

/** 留给客户端 30 秒历史超时一点余量。到点就停止本次补同步。 */
const HISTORY_BUDGET_MS = 25_000;

interface StoredMessage {
	event_id: string;
	type: string;
	role: string;
	created_at: string;
	content_json: string;
	raw_json: string | null;
}

export interface SessionHistoryOptions {
	mode: "db" | "fallback";
	attempts: number;
	jobs: SessionMessageJobStore;
	messages: SessionMessageStore;
	gateway: Pick<ProviderGateway, "listEvents">;
	sync: Pick<SessionMessageSync, "syncInline">;
	replica(sessionId: string): Promise<SessionReplica | null>;
}

function restore(row: StoredMessage): SessionEvent {
	if (row.raw_json) {
		const provider = JSON.parse(row.raw_json) as ProviderSessionEvent;
		return toContractEvent(provider);
	}
	const content = JSON.parse(row.content_json) as unknown;
	return {
		event_id: row.event_id,
		type: row.type || "message",
		...(row.role ? { role: row.role as SessionEvent["role"] } : {}),
		created_at: row.created_at,
		content: Array.isArray(content) ? content : [{ type: "text", text: "" }],
	} as SessionEvent;
}

/**
 * 浏览器主会话历史。子线程 /threads/{threadId}/events 第一期仍走 gateway.listEvents。
 * 水合、对账和审批不经过这里。
 */
export function createSessionHistory(options: SessionHistoryOptions) {
	async function ready(sessionId: string) {
		const row = await options.replica(sessionId);
		if (!row?.lastEventAt || row.status === "running" || row.messagesSyncedEpoch !== row.lastEventAt) return false;
		return (await options.jobs.inflight(sessionId)) == null;
	}

	async function localPage(
		sessionId: string,
		pageToken: string | undefined,
		afterId: string | undefined,
		limit: number,
	) {
		let afterOrdinal: number | undefined;
		if (pageToken) {
			const cursor = decodeMessageCursor(pageToken);
			if (!cursor) throw new KitError("invalid_request", "历史游标无效");
			afterOrdinal = cursor.ordinal;
		} else if (afterId) {
			const ordinal = await options.messages.ordinalOf(sessionId, afterId);
			if (ordinal == null) throw new KitError("invalid_request", "历史游标无效");
			afterOrdinal = ordinal;
		}
		const rows = await options.messages.page(sessionId, limit + 1, afterOrdinal);
		const page = rows.slice(0, limit);
		const last = page.at(-1);
		return {
			events: page.map(restore),
			next_page_token: rows.length > limit && last ? encodeMessageCursor(last.ordinal) : null,
		};
	}

	function usesCloudCursor(token: string | undefined) {
		return Boolean(token && !token.startsWith("kitm1."));
	}

	async function freshPage(
		sessionId: string,
		query: { pageToken?: string; afterId?: string; limit?: number; signal?: AbortSignal },
		limit: number,
	) {
		try {
			await options.sync.syncInline(sessionId, {
				attempts: options.attempts,
				deadline: Date.now() + HISTORY_BUDGET_MS,
				...(query.signal ? { signal: query.signal } : {}),
			});
		} catch (error) {
			if (query.signal?.aborted) throw error;
			if (error instanceof KitError && error.code === "not_found") throw error;
			if (options.mode === "fallback") return cloudPage(sessionId, query, limit);
			throw error;
		}
		return localPage(sessionId, undefined, query.afterId, limit);
	}

	function cloudPage(
		sessionId: string,
		query: { pageToken?: string; afterId?: string; limit?: number; signal?: AbortSignal },
		limit: number,
	) {
		return options.gateway.listEvents(sessionId, {
			limit,
			...(query.pageToken ? { pageToken: query.pageToken } : {}),
			...(query.afterId ? { afterId: query.afterId } : {}),
			...(query.signal ? { signal: query.signal } : {}),
		});
	}

	return {
		/**
		 * 第一页按同步代号决定是否补同步。本地游标只查本地库。
		 * fallback 只在补同步失败时改走云上，并且这一轮后续页继续用云上游标。
		 */
		async events(
			sessionId: string,
			query: { pageToken?: string; afterId?: string; limit?: number; signal?: AbortSignal } = {},
		) {
			const limit = query.limit ?? 100;
			const token = query.pageToken;
			if (usesCloudCursor(token)) {
				if (options.mode === "fallback") return cloudPage(sessionId, query, limit);
				throw new KitError("invalid_request", "历史游标无效");
			}
			if (token || (await ready(sessionId))) return localPage(sessionId, token, query.afterId, limit);
			return freshPage(sessionId, query, limit);
		},
	};
}

export type SessionHistory = ReturnType<typeof createSessionHistory>;
