import { KitError } from "@openagentkit/sdk/protocol";
import type { StoreDatabase } from "./database.ts";

export interface AgentsSessionStart {
	start_id: string;
	local_workspace_json?: string | null;
	member_id: string;
	agent_slug: string;
	agent_id: string;
	client_message_id: string;
	request_hash: string;
	session_id: string | null;
	title: string | null;
	admission_month: string;
	created_at: string;
}

/** 首轮 POST 之前登记请求，得到真实 Session ID 后才建立会话与用量账本。 */
export function createAgentsSessionStartStore(db: StoreDatabase) {
	async function get(startId: string) {
		return (await db.get("SELECT * FROM kit_agents_session_starts WHERE start_id = ?", startId)) as
			| AgentsSessionStart
			| undefined;
	}
	return {
		get,
		async pending(memberId: string) {
			return (await db.get("SELECT * FROM kit_agents_session_starts WHERE pending_member_id = ?", memberId)) as
				| AgentsSessionStart
				| undefined;
		},
		async pendingForAgent(slug: string) {
			return Boolean(
				await db.get(
					"SELECT 1 FROM kit_agents_session_starts WHERE agent_slug = ? AND pending_member_id IS NOT NULL LIMIT 1",
					slug,
				),
			);
		},
		async ownsFirstTurn(sessionId: string) {
			return Boolean(await db.get("SELECT 1 FROM kit_agents_session_starts WHERE session_id = ? LIMIT 1", sessionId));
		},
		async reserve(start: AgentsSessionStart) {
			const result = await db.insertIfAbsent(
				`INSERT INTO kit_agents_session_starts (start_id, member_id, pending_member_id, agent_slug, agent_id,
					client_message_id, request_hash, title, admission_month, created_at, local_workspace_json)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				"",
				start.start_id,
				start.member_id,
				start.member_id,
				start.agent_slug,
				start.agent_id,
				start.client_message_id,
				start.request_hash,
				start.title,
				start.admission_month,
				start.created_at,
				start.local_workspace_json ?? null,
			);
			return result.changes === 1;
		},
		async reject(startId: string) {
			await db.run("DELETE FROM kit_agents_session_starts WHERE start_id = ? AND session_id IS NULL", startId);
		},
		async complete(start: AgentsSessionStart, sessionId: string, persist: () => Promise<void>) {
			return db.transaction(async () => {
				const claim = await db.run(
					"UPDATE kit_agents_session_starts SET session_id = ?, pending_member_id = NULL WHERE start_id = ? AND session_id IS NULL",
					sessionId,
					start.start_id,
				);
				if (claim.changes !== 1) {
					if ((await get(start.start_id))?.session_id === sessionId) return;
					throw new KitError("conflict", "新会话的受理身份发生冲突");
				}
				await persist();
				const key = `message:${start.client_message_id}`;
				// 新上游会话在首轮前无消耗。第一次采集从零计入这轮的全部 Token。
				await db.run(
					`INSERT INTO kit_usage_limit_sessions (session_id, member_id, input_tokens, output_tokens, admission_month, agents_pending_key)
					VALUES (?, ?, 0, 0, ?, ?)`,
					sessionId,
					start.member_id,
					start.admission_month,
					key,
				);
				await db.run(
					`INSERT INTO kit_usage_limit_requests (session_id, request_key, member_id, request_hash, status, event_ids, created_at)
					VALUES (?, ?, ?, ?, 'accepted', '[]', ?)`,
					sessionId,
					key,
					start.member_id,
					start.request_hash,
					start.created_at,
				);
			});
		},
	};
}

export type AgentsSessionStartStore = ReturnType<typeof createAgentsSessionStartStore>;
