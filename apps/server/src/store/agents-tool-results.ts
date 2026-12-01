import type { StoreDatabase } from "./database.ts";

/** 只登记工具调用身份。文件写入前占位，回填和重启沿用同一身份。 */
export function createAgentsToolResultStore(db: StoreDatabase) {
	return {
		async has(sessionId: string, requestId: string) {
			return !!(await db.get(
				"SELECT request_id FROM kit_agents_tool_results WHERE request_id = ? AND session_id = ?",
				requestId,
				sessionId,
			));
		},
		async claim(sessionId: string, requestId: string) {
			const result = await db.insertIfAbsent(
				`INSERT INTO kit_agents_tool_results (request_id, session_id) VALUES (?, ?)`,
				"request_id",
				requestId,
				sessionId,
			);
			return result.changes === 1;
		},
	};
}

export type AgentsToolResultStore = ReturnType<typeof createAgentsToolResultStore>;
