import {
	assignOrdinals,
	replicaFingerprint,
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
	/** 写入该文档的同步代次。旧代次不能覆盖更高代次。 */
	generation: number;
}

/** 目标序号上已经是另一条事件。调用方应改用更大的序号再写，不能盖掉对方。 */
export class MessageOrdinalConflictError extends Error {
	constructor() {
		super("消息序号已被其他事件占用");
		this.name = "MessageOrdinalConflictError";
	}
}

export interface MessageDocumentCollection {
	/** 返回实际写入的序号。同 eventId 已在别的序号上时，沿用那个序号。 */
	put(row: MessageDocument): Promise<number>;
	/** 含已逻辑删除的文档，便于同 eventId 覆盖复活并避开唯一索引冲突。 */
	ordinalOf(sessionId: string, eventId: string): Promise<number | null>;
	/** 含已逻辑删除的文档，避免新序号撞上旧文档的唯一键。 */
	maxOrdinal(sessionId: string): Promise<number | null>;
	/** 只返回未删除文档。 */
	range(sessionId: string, afterOrdinal: number | undefined, limit: number): Promise<MessageDocument[]>;
	/** 只返回未删除文档，供删缺对齐。 */
	keys(sessionId: string): Promise<Array<{ ordinal: number; eventId: string }>>;
	/** 逻辑删除指定序号；不物理删文档。传入代次时，不碰更高代次的行。 */
	markDeleted(sessionId: string, ordinals: readonly number[], generation?: number): Promise<void>;
	/** 会话删完后封印：迟到写入不得清掉 isDeleted。 */
	sealSession(sessionId: string): Promise<void>;
	isSealed(sessionId: string): Promise<boolean>;
	/** 本会话是否已有更高代次。已逻辑删除的行和空列表水位都算。 */
	superseded(sessionId: string, generation: number): Promise<boolean>;
	/** 记下本代次已完成删缺。空列表没有正文行，也必须挡住旧代次再写入。 */
	noteGeneration(sessionId: string, generation: number): Promise<void>;
	writeFingerprint(sessionId: string, fingerprint: string): Promise<void>;
	readFingerprint(sessionId: string): Promise<string | null>;
}

const ORDINAL_ATTEMPTS = 16;

function documentOf(row: SessionMessageRow, generation: number): MessageDocument {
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
		generation,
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
	async function putRow(source: SessionMessageRow, ordinal: number, generation: number) {
		let cursor = ordinal;
		for (let attempt = 0; attempt < ORDINAL_ATTEMPTS; attempt++) {
			if (await collection.superseded(source.sessionId, generation)) return;
			const known = await collection.ordinalOf(source.sessionId, source.eventId);
			if (known != null) cursor = known;
			const sealed = await collection.isSealed(source.sessionId);
			try {
				const written = await collection.put({
					...documentOf({ ...source, ordinal: cursor }, generation),
					isDeleted: sealed,
				});
				if (await collection.isSealed(source.sessionId)) await collection.markDeleted(source.sessionId, [written]);
				else if (await collection.superseded(source.sessionId, generation))
					await collection.markDeleted(source.sessionId, [written], generation);
				return;
			} catch (error) {
				if (!(error instanceof MessageOrdinalConflictError)) throw error;
				const max = await collection.maxOrdinal(source.sessionId);
				cursor = (max ?? -1) + 1;
			}
		}
		throw new MessageOrdinalConflictError();
	}

	return {
		configured: true,
		async upsert(rows, generation = 0) {
			if (rows.length === 0) return;
			const incoming = new Map(rows.map((row) => [`${row.sessionId}\0${row.eventId}`, row]));
			const placed = await assignOrdinals(
				rows,
				(sessionId, eventId) => collection.ordinalOf(sessionId, eventId),
				(sessionId) => collection.maxOrdinal(sessionId),
			);
			for (const row of placed) {
				const source = incoming.get(`${row.sessionId}\0${row.eventId}`) ?? row;
				await putRow(source, row.ordinal, generation);
			}
		},
		async page(sessionId, limit, afterOrdinal) {
			if (await collection.isSealed(sessionId)) return [];
			const records = await collection.range(sessionId, afterOrdinal, limit);
			if (await collection.isSealed(sessionId)) return [];
			return records.map((record) => toStoredMessage(rowOf(record)));
		},
		async deleteMissing(sessionId, seenIds, generation) {
			if (typeof generation === "number" && Number.isFinite(generation))
				await collection.noteGeneration(sessionId, generation);
			const seen = new Set(seenIds);
			const stale = (await collection.keys(sessionId))
				.filter((key) => !seen.has(key.eventId))
				.map((key) => key.ordinal);
			await collection.markDeleted(sessionId, stale, generation);
		},
		async deleteSession(sessionId) {
			await collection.sealSession(sessionId);
		},
		ordinalOf(sessionId, eventId) {
			return collection.ordinalOf(sessionId, eventId);
		},
		async hasVisible(sessionId, eventId) {
			if (await collection.isSealed(sessionId)) return false;
			const keys = await collection.keys(sessionId);
			return keys.some((key) => key.eventId === eventId);
		},
		async rememberReplica(sessionId, eventIds) {
			await collection.writeFingerprint(sessionId, replicaFingerprint(eventIds));
		},
		async matchesReplica(sessionId) {
			if (await collection.isSealed(sessionId)) return false;
			const saved = await collection.readFingerprint(sessionId);
			if (!saved) return false;
			const keys = await collection.keys(sessionId);
			return replicaFingerprint(keys.map((key) => key.eventId)) === saved;
		},
	};
}
