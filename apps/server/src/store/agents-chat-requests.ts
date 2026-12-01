import { KitError } from "@openagentkit/sdk/protocol";
import type { StoreDatabase } from "./database.ts";

export interface AgentsPendingRequest {
	request_key: string;
	agents_after_turn_id: string | null;
	agents_after_item_id: string | null;
	agents_turn_id: string | null;
}

const messagePrefix = "message:";

/** 复用用量账本，只存请求与已观察到的上游身份。 */
export function createAgentsChatRequests(db: StoreDatabase) {
	async function release(sessionId: string, key: string) {
		await db.run(
			"UPDATE kit_usage_limit_sessions SET agents_pending_key = NULL WHERE session_id = ? AND agents_pending_key = ?",
			sessionId,
			key,
		);
	}
	return {
		async occupy(sessionId: string, key: string) {
			const result = await db.run(
				"UPDATE kit_usage_limit_sessions SET agents_pending_key = ? WHERE session_id = ? AND agents_pending_key IS NULL",
				key,
				sessionId,
			);
			if (result.changes !== 1)
				throw new KitError("conflict", "上一轮 Agents 会话仍待确认，请稍后重试", { retryable: true });
		},
		release,
		async pending(sessionId: string) {
			const row = await db.get(
				`SELECT r.request_key, r.agents_after_turn_id, r.agents_after_item_id, r.agents_turn_id
				FROM kit_usage_limit_sessions s JOIN kit_usage_limit_requests r
				ON r.session_id = s.session_id AND r.request_key = s.agents_pending_key WHERE s.session_id = ?`,
				sessionId,
			);
			return row as unknown as AgentsPendingRequest | undefined;
		},
		async hasRequests(sessionId: string) {
			return Boolean(await db.get("SELECT 1 FROM kit_usage_limit_requests WHERE session_id = ? LIMIT 1", sessionId));
		},
		async observe(sessionId: string, key: string, turnId: string, itemId: string, ended: boolean) {
			return db.transaction(async () => {
				const eventIds = JSON.stringify([itemId]);
				const result = await db.run(
					`UPDATE kit_usage_limit_requests SET agents_turn_id = ?, event_ids = ?, status = ?
					WHERE session_id = ? AND request_key = ? AND status <> 'settled'
					AND (agents_turn_id IS NULL OR (agents_turn_id = ? AND event_ids = ?))`,
					turnId,
					eventIds,
					ended ? "settled" : "accepted",
					sessionId,
					key,
					turnId,
					eventIds,
				);
				if (ended && result.changes === 1) await release(sessionId, key);
			});
		},
		async clientMessageId(sessionId: string, turnId: string, itemId: string) {
			const row = (await db.get(
				"SELECT request_key FROM kit_usage_limit_requests WHERE session_id = ? AND agents_turn_id = ? AND event_ids = ?",
				sessionId,
				turnId,
				JSON.stringify([itemId]),
			)) as { request_key: string } | undefined;
			const key = row?.request_key;
			return typeof key === "string" && key.startsWith(messagePrefix) ? key.slice(messagePrefix.length) : undefined;
		},
	};
}

export type AgentsChatRequests = ReturnType<typeof createAgentsChatRequests>;
