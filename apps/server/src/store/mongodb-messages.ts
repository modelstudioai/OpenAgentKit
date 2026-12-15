import { type Collection, MongoClient } from "mongodb";
import type { MessageDocument, MessageDocumentCollection } from "./session-message-documents.ts";

/** 正文集合。启动后按需创建，不读环境变量。 */
const MESSAGE_COLLECTION = "kit_session_messages";

/** 未删除：false，或旧文档尚未写入该字段。 */
const ACTIVE = { isDeleted: { $ne: true } } as const;
/** 会话已删完正文后的封印行。迟到写入不得清掉 isDeleted。 */
export const SESSION_SEAL_EVENT_ID = "__kit_session_sealed__";
const SESSION_SEAL_ORDINAL = -1;

export function createMongoMessageCollection(url: string): MessageDocumentCollection & { close(): Promise<void> } {
	const client = new MongoClient(url);
	let opening: Promise<Collection<MessageDocument>> | undefined;

	const documents = () => {
		opening ??= open();
		return opening;
	};

	async function open() {
		try {
			await client.connect();
			const collection = client.db().collection<MessageDocument>(MESSAGE_COLLECTION);
			await collection.createIndexes([
				{ key: { sessionId: 1, ordinal: 1 }, unique: true, name: "session_ordinal" },
				{ key: { sessionId: 1, eventId: 1 }, unique: true, name: "session_event" },
				{ key: { sessionId: 1, isDeleted: 1, ordinal: 1 }, name: "session_active_ordinal" },
			]);
			return collection;
		} catch (error) {
			opening = undefined;
			throw error;
		}
	}

	async function isSealed(sessionId: string) {
		const collection = await documents();
		const found = await collection.findOne(
			{ sessionId, eventId: SESSION_SEAL_EVENT_ID },
			{ projection: { _id: 1 } },
		);
		return Boolean(found);
	}

	return {
		async close() {
			opening = undefined;
			await client.close();
		},
		async put(row) {
			const collection = await documents();
			const sealed = await isSealed(row.sessionId);
			await collection.replaceOne(
				{ sessionId: row.sessionId, ordinal: row.ordinal },
				{ ...row, isDeleted: sealed },
				{ upsert: true },
			);
		},
		async ordinalOf(sessionId, eventId) {
			const collection = await documents();
			const found = await collection.findOne({ sessionId, eventId }, { projection: { ordinal: 1 } });
			return found?.ordinal ?? null;
		},
		async maxOrdinal(sessionId) {
			const collection = await documents();
			const found = await collection
				.find({ sessionId, ordinal: { $gte: 0 } })
				.sort({ ordinal: -1 })
				.limit(1)
				.next();
			return found?.ordinal ?? null;
		},
		async range(sessionId, afterOrdinal, limit) {
			const collection = await documents();
			const filter =
				afterOrdinal == null
					? { sessionId, ...ACTIVE, ordinal: { $gte: 0 } }
					: { sessionId, ...ACTIVE, ordinal: { $gt: afterOrdinal } };
			return collection.find(filter).sort({ ordinal: 1 }).limit(limit).toArray();
		},
		async keys(sessionId) {
			const collection = await documents();
			const rows = await collection
				.find({ sessionId, ...ACTIVE, ordinal: { $gte: 0 } }, { projection: { ordinal: 1, eventId: 1 } })
				.toArray();
			return rows.map((row) => ({ ordinal: row.ordinal, eventId: row.eventId }));
		},
		async markDeleted(sessionId, ordinals) {
			if (ordinals.length === 0) return;
			const collection = await documents();
			await collection.updateMany(
				{ sessionId, ordinal: { $in: [...ordinals] }, ...ACTIVE },
				{ $set: { isDeleted: true } },
			);
		},
		async sealSession(sessionId) {
			const collection = await documents();
			await collection.updateMany({ sessionId, ...ACTIVE }, { $set: { isDeleted: true } });
			await collection.replaceOne(
				{ sessionId, eventId: SESSION_SEAL_EVENT_ID },
				{
					sessionId,
					ordinal: SESSION_SEAL_ORDINAL,
					eventId: SESSION_SEAL_EVENT_ID,
					type: "kit.seal",
					role: "",
					content: "",
					raw: null,
					createdAt: new Date(0).toISOString(),
					storedBytes: 0,
					isDeleted: true,
				},
				{ upsert: true },
			);
		},
		isSealed,
	};
}
