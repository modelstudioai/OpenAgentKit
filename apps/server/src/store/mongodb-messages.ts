import { type Collection, MongoClient } from "mongodb";
import type { MessageDocument, MessageDocumentCollection } from "./session-message-documents.ts";

/** 正文集合。启动后按需创建，不读环境变量。 */
const MESSAGE_COLLECTION = "kit_session_messages";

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
			]);
			return collection;
		} catch (error) {
			opening = undefined;
			throw error;
		}
	}

	return {
		async close() {
			opening = undefined;
			await client.close();
		},
		async put(row) {
			const collection = await documents();
			await collection.replaceOne({ sessionId: row.sessionId, ordinal: row.ordinal }, row, { upsert: true });
		},
		async ordinalOf(sessionId, eventId) {
			const collection = await documents();
			const found = await collection.findOne({ sessionId, eventId }, { projection: { ordinal: 1 } });
			return found?.ordinal ?? null;
		},
		async maxOrdinal(sessionId) {
			const collection = await documents();
			const found = await collection.find({ sessionId }).sort({ ordinal: -1 }).limit(1).next();
			return found?.ordinal ?? null;
		},
		async range(sessionId, afterOrdinal, limit) {
			const collection = await documents();
			const filter = afterOrdinal == null ? { sessionId } : { sessionId, ordinal: { $gt: afterOrdinal } };
			return collection.find(filter).sort({ ordinal: 1 }).limit(limit).toArray();
		},
		async keys(sessionId) {
			const collection = await documents();
			const rows = await collection.find({ sessionId }, { projection: { ordinal: 1, eventId: 1 } }).toArray();
			return rows.map((row) => ({ ordinal: row.ordinal, eventId: row.eventId }));
		},
		async deleteOrdinals(sessionId, ordinals) {
			if (ordinals.length === 0) return;
			const collection = await documents();
			await collection.deleteMany({ sessionId, ordinal: { $in: [...ordinals] } });
		},
	};
}
