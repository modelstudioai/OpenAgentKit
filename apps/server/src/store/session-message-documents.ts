import {
	assignOrdinals,
	type SessionMessageRow,
	type SessionMessageStore,
	toStoredMessage,
} from "./session-messages.ts";

/** 正文集合里的一条消息。同一会话内用 ordinal 排序，用 eventId 覆盖。删除只写 isDeleted。 */
export interface MessageDocument {
	sessionId: string;
	ordinal: number;
	eventId: string;
	type: string;
	role: string;
	content: string;
	raw: string | null;
	createdAt: string;
	storedBytes: number;
	/** false / 缺省表示仍有效。 */
	isDeleted: boolean;
}

export interface MessageDocumentCollection {
	put(row: MessageDocument): Promise<void>;
	/** 含已逻辑删除的文档，便于同 eventId 覆盖复活并避开唯一索引冲突。 */
	ordinalOf(sessionId: string, eventId: string): Promise<number | null>;
	/** 含已逻辑删除的文档，避免新序号撞上旧文档的唯一键。 */
	maxOrdinal(sessionId: string): Promise<number | null>;
	/** 只返回未删除文档。 */
	range(sessionId: string, afterOrdinal: number | undefined, limit: number): Promise<MessageDocument[]>;
	/** 只返回未删除文档，供删缺对齐。 */
	keys(sessionId: string): Promise<Array<{ ordinal: number; eventId: string }>>;
	/** 逻辑删除指定序号；不物理删文档。 */
	markDeleted(sessionId: string, ordinals: readonly number[]): Promise<void>;
	/** 会话删完后封印：迟到写入不得清掉 isDeleted。 */
	sealSession(sessionId: string): Promise<void>;
	isSealed(sessionId: string): Promise<boolean>;
}

function documentOf(row: SessionMessageRow): MessageDocument {
	return {
		sessionId: row.sessionId,
		ordinal: row.ordinal,
		eventId: row.eventId,
		type: row.type,
		role: row.role,
		content: row.contentJson,
		raw: row.rawJson,
		createdAt: row.createdAt,
		storedBytes: row.storedBytes,
		isDeleted: false,
	};
}

function rowOf(record: MessageDocument, sample?: SessionMessageRow): SessionMessageRow {
	return {
		sessionId: record.sessionId,
		eventId: record.eventId,
		ordinal: record.ordinal,
		object: sample?.object ?? "message",
		status: sample?.status ?? "completed",
		role: record.role,
		type: record.type,
		createdAt: record.createdAt,
		isError: sample?.isError ?? null,
		contentJson: record.content,
		metadataJson: sample?.metadataJson ?? null,
		rawJson: record.raw,
		subjectId: sample?.subjectId ?? "",
		purpose: sample?.purpose ?? "experience",
		storedBytes: record.storedBytes,
		lastJobId: sample?.lastJobId ?? "",
		syncedAt: sample?.syncedAt ?? record.createdAt,
	};
}

export function createDocumentSessionMessageStore(collection: MessageDocumentCollection): SessionMessageStore {
	return {
		configured: true,
		async upsert(rows) {
			if (rows.length === 0) return;
			const incoming = new Map(rows.map((row) => [`${row.sessionId}\0${row.eventId}`, row]));
			const placed = await assignOrdinals(
				rows,
				(sessionId, eventId) => collection.ordinalOf(sessionId, eventId),
				(sessionId) => collection.maxOrdinal(sessionId),
			);
			for (const row of placed) {
				const source = incoming.get(`${row.sessionId}\0${row.eventId}`) ?? row;
				await collection.put(documentOf({ ...source, ordinal: row.ordinal }));
			}
		},
		async page(sessionId, limit, afterOrdinal) {
			const records = await collection.range(sessionId, afterOrdinal, limit);
			return records.map((record) => toStoredMessage(rowOf(record)));
		},
		async deleteMissing(sessionId, seenIds) {
			const seen = new Set(seenIds);
			const stale = (await collection.keys(sessionId))
				.filter((key) => !seen.has(key.eventId))
				.map((key) => key.ordinal);
			await collection.markDeleted(sessionId, stale);
		},
		async deleteSession(sessionId) {
			await collection.sealSession(sessionId);
		},
		ordinalOf(sessionId, eventId) {
			return collection.ordinalOf(sessionId, eventId);
		},
	};
}
