import { KitError, type SessionEvent } from "@openagentkit/sdk/protocol";
import type { ProviderSessionEvent } from "@openagentpack/sdk";
import { toContractEvent } from "../gateway/bailian/sdk.ts";
import type { SessionMessageJobStore } from "../store/session-message-jobs.ts";
import {
	cursorVersion,
	decodeMessageCursor,
	encodeMessageCursor,
	type SessionMessageStore,
} from "../store/session-messages.ts";
import type { SessionReplica } from "../store/session-replicas.ts";
import type { SessionMessageSync } from "./session-message-sync.ts";

/** 留给客户端 30 秒历史超时一点余量。到点就停止本次补同步。 */
const HISTORY_BUDGET_MS = 25_000;
/** 一次历史打开里补同步的立即重试次数。用尽后历史接口返回错误。 */
export const HISTORY_SYNC_ATTEMPTS = 3;

interface StoredMessage {
	event_id: string;
	type: string;
	role: string;
	created_at: string;
	content_json: string;
	raw_json: string | null;
}

interface HistoryQuery {
	pageToken?: string;
	afterId?: string;
	limit?: number;
	signal?: AbortSignal;
}

export interface SessionHistoryOptions {
	attempts: number;
	jobs: SessionMessageJobStore;
	messages: SessionMessageStore;
	sync: Pick<SessionMessageSync, "syncInline">;
	replica(sessionId: string): Promise<SessionReplica | null>;
	/** 云上当前最后一条。空列表返回 null。 */
	tail(sessionId: string, signal?: AbortSignal): Promise<{ id: string; settled: boolean } | null>;
	/** 未配置 MongoDB 时直接返回云上这一页。不入队、不补同步、不写本地。 */
	providerEvents(
		sessionId: string,
		query: HistoryQuery,
	): Promise<{ events: SessionEvent[]; next_page_token: string | null }>;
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
	function changed(): never {
		throw new KitError("provider_error", "会话历史已更新，请从第一页重新读取", { retryable: true });
	}

	/** 补同步在首笔写入之前撤销 SQL 版本。前后两次核对，避免把并发重建的中间状态交给客户端。 */
	async function published(sessionId: string) {
		const saved = (await options.replica(sessionId))?.messagesSyncedEpoch;
		if (!saved || saved !== (await options.messages.revision(sessionId)) || (await options.jobs.inflight(sessionId)))
			return changed();
		return saved;
	}

	async function aligned(sessionId: string, signal?: AbortSignal) {
		if (await options.jobs.inflight(sessionId)) return null;
		const tail = await options.tail(sessionId, signal);
		const replica = await options.replica(sessionId);
		const saved = replica?.messagesSyncedEventId;
		if (!tail) {
			if (saved !== "" || (await options.messages.page(sessionId, 1)).length !== 0) return null;
			return { empty: true } as const;
		}
		if (!tail.settled || !tail.id || tail.id.startsWith("kit.noid.") || saved !== tail.id) return null;
		const revision = replica?.messagesSyncedEpoch;
		if (!revision || !(await options.messages.matchesReplica(sessionId, revision))) return null;
		return { empty: false, revision } as const;
	}

	async function startPosition(sessionId: string, query: HistoryQuery, revision: string) {
		if (query.pageToken) {
			const cursor = decodeMessageCursor(query.pageToken);
			if (!cursor || cursor.version !== cursorVersion(revision)) return changed();
			return cursor.ordinal;
		}
		if (!query.afterId) return undefined;
		const ordinal = await options.messages.ordinalOf(sessionId, query.afterId);
		if (ordinal == null) throw new KitError("invalid_request", "历史游标无效");
		return ordinal;
	}

	async function localPage(sessionId: string, query: HistoryQuery, limit: number, revision: string) {
		const afterOrdinal = await startPosition(sessionId, query, revision);
		const rows = await options.messages.page(sessionId, limit + 1, afterOrdinal);
		if ((await published(sessionId)) !== revision) return changed();
		const page = rows.slice(0, limit);
		const last = page.at(-1);
		return {
			events: page.map(restore),
			next_page_token: rows.length > limit && last ? encodeMessageCursor(last.ordinal, revision) : null,
		};
	}

	async function firstPage(sessionId: string, query: HistoryQuery, limit: number) {
		const match = await aligned(sessionId, query.signal);
		if (match?.empty) {
			if (query.afterId) throw new KitError("invalid_request", "历史游标无效");
			return { events: [], next_page_token: null };
		}
		if (match) return localPage(sessionId, query, limit, match.revision);
		await options.sync.syncInline(sessionId, {
			attempts: options.attempts,
			deadline: Date.now() + HISTORY_BUDGET_MS,
			...(query.signal ? { signal: query.signal } : {}),
		});
		return localPage(sessionId, query, limit, await published(sessionId));
	}

	return {
		/**
		 * 已配置 MongoDB：第一页只向云上要最后一条。编号与上次完整副本一致，且这条已经定稿，就读 MongoDB。
		 * 否则在这次请求里补同步。补同步若被更新任务接管，会接着拉完那一轮，不返回还没删缺的副本。
		 * 带 kitm1 游标的后续页不再问云上。
		 * 未配置时关闭回写，整页改读 Provider，游标原样透传。
		 */
		async events(sessionId: string, query: HistoryQuery = {}) {
			const limit = query.limit ?? 100;
			if (!options.messages.configured) return options.providerEvents(sessionId, { ...query, limit });
			if (!query.pageToken) return firstPage(sessionId, query, limit);
			if (!query.pageToken.startsWith("kitm1.")) throw new KitError("invalid_request", "历史游标无效");
			return localPage(sessionId, query, limit, await published(sessionId));
		},
	};
}

export type SessionHistory = ReturnType<typeof createSessionHistory>;
