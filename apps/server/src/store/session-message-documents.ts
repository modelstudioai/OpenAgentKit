import {
	assignOrdinals,
	type ReplicaKey,
	replicaRevision,
	type SessionMessageRow,
	type SessionMessageStore,
	toStoredMessage,
	verifyReplica,
} from "./session-messages.ts";

/** 正文集合里的一条消息。同一会话内用 ordinal 排序，用 eventId 覆盖。删除只写 isDeleted。 */
export interface MessageDocument {
	sessionId: string;
	ordinal: number;
	position?: number;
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
	/** 先写不可见行，按代次和封印决定是否激活。必须在存储端保证这一点，写入方可能收不到回执。 */
	put(row: MessageDocument): Promise<number>;
	/** 含已逻辑删除的文档，便于同 eventId 覆盖复活并避开唯一索引冲突。 */
	ordinalOf(sessionId: string, eventId: string): Promise<number | null>;
	/** 含已逻辑删除的文档，避免新序号撞上旧文档的唯一键。 */
	maxOrdinal(sessionId: string): Promise<number | null>;
	positionOf(sessionId: string, eventId: string): Promise<number | null>;
	currentGeneration(sessionId: string): Promise<number>;
	/** 只返回未删除文档。 */
	range(sessionId: string, afterOrdinal: number | undefined, limit: number): Promise<MessageDocument[]>;
	/** 只返回未删除文档，供删缺对齐。 */
	keys(sessionId: string): Promise<ReplicaKey[]>;
	/** 逻辑删除指定序号；不物理删文档。传入代次时，不碰更高代次的行。 */
	markDeleted(sessionId: string, ordinals: readonly number[], generation?: number): Promise<void>;
	/** 会话删完后封印：迟到写入不得清掉 isDeleted。 */
	sealSession(sessionId: string): Promise<void>;
	isSealed(sessionId: string): Promise<boolean>;
	/** 本会话是否已有更高代次。已逻辑删除的行和空列表水位都算。 */
	superseded(sessionId: string, generation: number): Promise<boolean>;
	/** 全量重写完毕，提升水位并使旧代正文（包括在途写入）不可见。 */
	noteGeneration(sessionId: string, generation: number): Promise<void>;
	writeFingerprint(sessionId: string, fingerprint: string, generation?: number): Promise<void>;
	readFingerprint(sessionId: string): Promise<string | null>;
}

const ORDINAL_ATTEMPTS = 16;

function documentOf(row: SessionMessageRow, generation: number): MessageDocument {
	return {
		sessionId: row.sessionId,
		ordinal: row.ordinal,
		position: row.position ?? row.ordinal,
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
		ordinal: record.position ?? record.ordinal,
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
			try {
				await collection.put(documentOf({ ...source, ordinal: cursor }, generation));
				return;
			} catch (error) {
				if (!(error instanceof MessageOrdinalConflictError)) throw error;
				const known = await collection.ordinalOf(source.sessionId, source.eventId);
				cursor = known ?? ((await collection.maxOrdinal(source.sessionId)) ?? -1) + 1;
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
			return collection.positionOf(sessionId, eventId);
		},
		async hasVisible(sessionId, eventId) {
			if (await collection.isSealed(sessionId)) return false;
			const keys = await collection.keys(sessionId);
			return keys.some((key) => key.eventId === eventId);
		},
		currentGeneration: (sessionId) => collection.currentGeneration(sessionId),
		async rememberReplica(sessionId, eventIds, generation) {
			const revision = replicaRevision(eventIds, generation ?? 0);
			if ((await collection.isSealed(sessionId)) || !verifyReplica(await collection.keys(sessionId), revision))
				throw new Error("消息副本未完整写入");
			await collection.writeFingerprint(sessionId, revision, generation);
			return revision;
		},
		async revision(sessionId) {
			if (await collection.isSealed(sessionId)) return null;
			const saved = await collection.readFingerprint(sessionId);
			if (!saved || (await collection.superseded(sessionId, Number(saved.split(".")[0])))) return null;
			return saved;
		},
		async matchesReplica(sessionId, expected) {
			if (await collection.isSealed(sessionId)) return false;
			const saved = await collection.readFingerprint(sessionId);
			if (!saved || (expected && saved !== expected)) return false;
			return verifyReplica(await collection.keys(sessionId), saved);
		},
	};
}
