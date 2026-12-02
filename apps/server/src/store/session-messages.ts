import type { StoreDatabase } from "./database.ts";

export interface SessionMessageRow {
	sessionId: string;
	eventId: string;
	object: string;
	status: string;
	role: string;
	type: string;
	createdAt: string;
	isError: number | null;
	contentJson: string;
	metadataJson: string | null;
	rawJson: string | null;
	ordinal: number;
	subjectId: string;
	purpose: string;
	storedBytes: number;
	lastJobId: string;
	syncedAt: string;
}

const PAGE_COLUMNS = `event_id, ordinal, object, status, role, type, created_at, is_error, content_json, metadata_json, raw_json`;

/** 游标是这一遍列出顺序里的位置。事件 ID 不能当顺序。 */
export function encodeMessageCursor(ordinal: number) {
	return `kitm1.${ordinal}`;
}

export function decodeMessageCursor(token: string): { ordinal: number } | null {
	if (!token.startsWith("kitm1.")) return null;
	const rest = token.slice("kitm1.".length);
	if (!/^\d+$/.test(rest)) return null;
	return { ordinal: Number(rest) };
}

export function createSessionMessageStore(db: StoreDatabase) {
	return {
		async nextOrdinal(sessionId: string) {
			const row = (await db.get(
				"SELECT COALESCE(MAX(ordinal) + 1, 0) AS next_ordinal FROM kit_session_messages WHERE session_id = ?",
				sessionId,
			)) as { next_ordinal: number };
			return row.next_ordinal;
		},

		async ordinalOf(sessionId: string, eventId: string) {
			const row = (await db.get(
				"SELECT ordinal FROM kit_session_messages WHERE session_id = ? AND event_id = ?",
				sessionId,
				eventId,
			)) as { ordinal: number } | undefined;
			return row?.ordinal ?? null;
		},

		async sizes(sessionId: string) {
			const rows = (await db.all(
				"SELECT event_id, stored_bytes FROM kit_session_messages WHERE session_id = ?",
				sessionId,
			)) as { event_id: string; stored_bytes: number }[];
			return new Map(rows.map((row) => [row.event_id, row.stored_bytes]));
		},

		async upsert(rows: SessionMessageRow[]) {
			if (rows.length === 0) return;
			await db.transaction(async () => {
				for (const row of rows) {
					await db.upsert(
						`INSERT INTO kit_session_messages
						(session_id, event_id, ordinal, object, status, role, type, created_at, is_error, content_json, metadata_json,
						raw_json, subject_id, purpose, stored_bytes, last_job_id, synced_at)
						VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
						"session_id, event_id",
						`ordinal=excluded.ordinal, object=excluded.object, status=excluded.status, role=excluded.role,
						type=excluded.type, created_at=excluded.created_at, is_error=excluded.is_error,
						content_json=excluded.content_json, metadata_json=excluded.metadata_json, raw_json=excluded.raw_json,
						subject_id=excluded.subject_id, purpose=excluded.purpose, stored_bytes=excluded.stored_bytes,
						last_job_id=excluded.last_job_id, synced_at=excluded.synced_at`,
						row.sessionId,
						row.eventId,
						row.ordinal,
						row.object,
						row.status,
						row.role,
						row.type,
						row.createdAt,
						row.isError,
						row.contentJson,
						row.metadataJson,
						row.rawJson,
						row.subjectId,
						row.purpose,
						row.storedBytes,
						row.lastJobId,
						row.syncedAt,
					);
				}
			});
		},

		async page(sessionId: string, limit: number, afterOrdinal?: number) {
			const rows =
				afterOrdinal == null
					? await db.all(
							`SELECT ${PAGE_COLUMNS} FROM kit_session_messages
						WHERE session_id = ? ORDER BY ordinal, event_id LIMIT ?`,
							sessionId,
							limit,
						)
					: await db.all(
							`SELECT ${PAGE_COLUMNS} FROM kit_session_messages
						WHERE session_id = ? AND ordinal > ?
						ORDER BY ordinal, event_id LIMIT ?`,
							sessionId,
							afterOrdinal,
							limit,
						);
			return rows as {
				event_id: string;
				ordinal: number;
				object: string;
				status: string;
				role: string;
				type: string;
				created_at: string;
				is_error: number | null;
				content_json: string;
				metadata_json: string | null;
				raw_json: string | null;
			}[];
		},

		async deleteMissing(sessionId: string, seenIds: readonly string[]) {
			const seen = new Set(seenIds);
			const rows = (await db.all("SELECT event_id FROM kit_session_messages WHERE session_id = ?", sessionId)) as {
				event_id: string;
			}[];
			const stale = rows.map((row) => row.event_id).filter((id) => !seen.has(id));
			for (let index = 0; index < stale.length; index += 500) {
				const chunk = stale.slice(index, index + 500);
				await db.run(
					`DELETE FROM kit_session_messages WHERE session_id = ? AND event_id IN (${chunk.map(() => "?").join(",")})`,
					sessionId,
					...chunk,
				);
			}
		},
	};
}

export type SessionMessageStore = ReturnType<typeof createSessionMessageStore>;
