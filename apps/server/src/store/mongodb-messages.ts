import { type Collection, MongoClient } from "mongodb";
import {
	type MessageDocument,
	type MessageDocumentCollection,
	MessageOrdinalConflictError,
} from "./session-message-documents.ts";

/** 正文集合。启动后按需创建，不读环境变量。 */
const MESSAGE_COLLECTION = "kit_session_messages";

/** 未删除：false，或旧文档尚未写入该字段。 */
const ACTIVE = { isDeleted: { $ne: true } } as const;
/** 会话已删完正文后的封印行。迟到写入不得清掉 isDeleted。 */
export const SESSION_SEAL_EVENT_ID = "__kit_session_sealed__";
const SESSION_SEAL_ORDINAL = -1;
/** 空列表删缺没有正文行，用这条记下代次水位。 */
const SYNC_WATERMARK_EVENT_ID = "__kit_sync_generation__";
const FINGERPRINT_PREFIX = "kitfp2:";
const SYNC_WATERMARK_ORDINAL = -2;
const SEALED_GENERATION = Number.MAX_SAFE_INTEGER;

function newerThan(sessionId: string, generation: number) {
	return {
		sessionId,
		generation: { $gt: generation },
		$or: [{ ordinal: { $gte: 0 } }, { eventId: SYNC_WATERMARK_EVENT_ID }],
	};
}

function duplicateKey(error: unknown) {
	return typeof error === "object" && error !== null && "code" in error && error.code === 11000;
}

async function advanceWatermark(collection: Collection<MessageDocument>, sessionId: string, generation: number) {
	const watermark = {
		sessionId,
		ordinal: SYNC_WATERMARK_ORDINAL,
		eventId: SYNC_WATERMARK_EVENT_ID,
		type: "kit.generation",
		role: "",
		content: "",
		raw: null,
		createdAt: new Date(0).toISOString(),
		storedBytes: 0,
		isDeleted: true,
	};
	try {
		await collection.updateOne(
			{ sessionId, eventId: SYNC_WATERMARK_EVENT_ID },
			{ $max: { generation }, $setOnInsert: watermark },
			{ upsert: true },
		);
	} catch (error) {
		if (!duplicateKey(error)) throw error;
		await collection.updateOne({ sessionId, eventId: SYNC_WATERMARK_EVENT_ID }, { $max: { generation } });
	}
}

/** 先写不可见正文。即使写入已落地、回执丢失，也不需要靠后续补偿恢复删除标记。 */
async function stage(collection: Collection<MessageDocument>, row: MessageDocument) {
	const { sessionId, eventId, ordinal, generation } = row;
	if (ordinal < 0 || eventId === SESSION_SEAL_EVENT_ID || eventId === SYNC_WATERMARK_EVENT_ID) {
		throw new Error("消息与会话内部标记冲突");
	}
	const writable = {
		sessionId,
		eventId,
		$or: [{ generation: { $lte: generation } }, { generation: { $exists: false } }],
	};
	const next = { ...row, position: row.position ?? ordinal, isDeleted: true };
	const replaced = await collection.replaceOne({ ...writable, ordinal }, next);
	if (replaced.matchedCount) return ordinal;
	const existing = await collection.findOne({ sessionId, eventId }, { projection: { ordinal: 1, generation: 1 } });
	if (existing) {
		if ((existing.generation ?? 0) <= generation) {
			await collection.replaceOne(writable, {
				...next,
				ordinal: existing.ordinal,
				position: row.position ?? existing.ordinal,
			});
		}
		return existing.ordinal;
	}
	try {
		await collection.insertOne(next);
		return ordinal;
	} catch (error) {
		if (!duplicateKey(error)) throw error;
		throw new MessageOrdinalConflictError();
	}
}

/** 只修复可明确定位的凭据；不改主机、数据库或查询参数。 */
function encodeMongoCredentials(url: string): string | undefined {
	const protocol = /^(mongodb(?:\+srv)?:\/\/)/.exec(url)?.[0];
	if (!protocol) return undefined;
	const rest = url.slice(protocol.length);
	const separators = [...rest.matchAll(/@(?=[^@/?#\s]+\/[^/?#]+)/g)];
	if (separators.length !== 1) return undefined;
	const at = separators[0]?.index;
	if (at == null) return undefined;
	const credentials = rest.slice(0, at);
	const colon = credentials.indexOf(":");
	// 原始 / 可能已经进入路径或查询，无法证明最后的 @ 仍是凭据分隔符。
	if (colon <= 0 || /[/\r\n]/.test(credentials)) return undefined;
	const username = credentials.slice(0, colon);
	if (/[/?#[\]]/.test(username)) return undefined;
	try {
		// %HH 一律沿用 URI 的转义语义，混合输入也不重复编码已有转义。
		const encode = (value: string) => encodeURIComponent(value).replace(/%25([\da-f]{2})/gi, "%$1");
		return `${protocol}${encode(username)}:${encode(credentials.slice(colon + 1))}${rest.slice(at)}`;
	} catch {
		return undefined;
	}
}

/** 构造时兼容未编码密码；此处不连接，也不因认证或网络失败重新尝试。 */
export function createMongoMessageClient(url: string): MongoClient {
	try {
		return new MongoClient(url);
	} catch (error) {
		// URI 解析依赖和驱动各有 MongoParseError，不能只用 instanceof 判断。
		const encoded =
			error instanceof Error && error.name === "MongoParseError" ? encodeMongoCredentials(url) : undefined;
		if (encoded) {
			try {
				return new MongoClient(encoded);
			} catch {
				// 不附带驱动原始错误，避免畸形连接串中的凭据进入日志。
			}
		}
		throw new Error("KIT_MONGODB_URL 无效；请核对地址和参数，无法明确识别的凭据须手动百分号编码");
	}
}

export function createMongoMessageCollection(url: string): MessageDocumentCollection & { close(): Promise<void> } {
	const client = createMongoMessageClient(url);
	let opening: Promise<Collection<MessageDocument>> | undefined;

	const documents = () => {
		opening ??= open();
		return opening;
	};

	async function open() {
		try {
			await client.connect();
			// 代次和封印必须从写入所在的主节点读取，避免连接串的从库偏好读到旧水位。
			const collection = client.db().collection<MessageDocument>(MESSAGE_COLLECTION, { readPreference: "primary" });
			await collection.createIndexes([
				{ key: { sessionId: 1, ordinal: 1 }, unique: true, name: "session_ordinal" },
				{ key: { sessionId: 1, eventId: 1 }, unique: true, name: "session_event" },
				{ key: { sessionId: 1, position: 1 }, name: "session_position" },
				{ key: { sessionId: 1, generation: -1 }, name: "session_generation" },
			]);
			return collection;
		} catch (error) {
			opening = undefined;
			throw error;
		}
	}

	async function isSealed(sessionId: string) {
		const collection = await documents();
		const found = await collection.findOne({ sessionId, eventId: SESSION_SEAL_EVENT_ID }, { projection: { _id: 1 } });
		return Boolean(found);
	}

	return {
		async close() {
			opening = undefined;
			await client.close();
		},
		async put(row) {
			const collection = await documents();
			const { sessionId, eventId, generation } = row;
			const ordinal = await stage(collection, row);
			if (row.isDeleted || (await isSealed(sessionId))) return ordinal;
			const newer = await collection.findOne(newerThan(sessionId, generation), { projection: { _id: 1 } });
			if (!newer) {
				// 检查后发生的删缺或封印会推进暂存行的代次，旧请求无法让它重新可见。
				await collection.updateOne({ sessionId, eventId, ordinal, generation }, { $set: { isDeleted: false } });
			}
			return ordinal;
		},
		async currentGeneration(sessionId) {
			const collection = await documents();
			const latest = await collection.findOne(
				{ sessionId, ordinal: { $ne: SESSION_SEAL_ORDINAL } },
				{ sort: { generation: -1 }, projection: { generation: 1 } },
			);
			if (await isSealed(sessionId)) throw new Error("会话已封印");
			return latest?.generation ?? 0;
		},
		async superseded(sessionId, generation) {
			const collection = await documents();
			const found = await collection.findOne(newerThan(sessionId, generation), { projection: { _id: 1 } });
			return Boolean(found);
		},
		async writeFingerprint(sessionId, fingerprint, generation = 0) {
			const collection = await documents();
			if (generation === 0) await advanceWatermark(collection, sessionId, generation);
			const result = await collection.updateOne(
				{ sessionId, eventId: SYNC_WATERMARK_EVENT_ID, generation },
				{ $set: { content: `${FINGERPRINT_PREFIX}${generation}:${fingerprint}` } },
			);
			if (!result.matchedCount) throw new Error("副本代次已失效");
		},
		async readFingerprint(sessionId) {
			const collection = await documents();
			const found = await collection.findOne(
				{ sessionId, eventId: SYNC_WATERMARK_EVENT_ID },
				{ projection: { content: 1, generation: 1 } },
			);
			const prefix = `${FINGERPRINT_PREFIX}${found?.generation}:`;
			return found?.content?.startsWith(prefix) ? found.content.slice(prefix.length) : null;
		},
		async noteGeneration(sessionId, generation) {
			const collection = await documents();
			await advanceWatermark(collection, sessionId, generation);
			// 整轮已写完，保留的事件全部属于当前代。先推进水位阻止迟到新增，再挡住已经暂存、正等待激活的旧行。
			await collection.updateMany(
				{
					sessionId,
					ordinal: { $gte: 0 },
					$or: [{ generation: { $lt: generation } }, { generation: { $exists: false } }],
				},
				{ $set: { isDeleted: true, generation } },
			);
		},
		async ordinalOf(sessionId, eventId) {
			const collection = await documents();
			const found = await collection.findOne({ sessionId, eventId }, { projection: { ordinal: 1 } });
			return found?.ordinal ?? null;
		},
		async positionOf(sessionId, eventId) {
			const collection = await documents();
			const found = await collection.findOne({ sessionId, eventId, ...ACTIVE }, { projection: { position: 1 } });
			return found?.position ?? null;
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
		async range(sessionId, afterPosition, limit) {
			if (await isSealed(sessionId)) return [];
			const collection = await documents();
			const filter = { sessionId, ...ACTIVE, position: { $gt: afterPosition ?? -1 } };
			const rows = await collection.find(filter).sort({ position: 1 }).limit(limit).toArray();
			if (await isSealed(sessionId)) return [];
			return rows;
		},
		async keys(sessionId) {
			if (await isSealed(sessionId)) return [];
			const collection = await documents();
			const rows = await collection
				.find(
					{ sessionId, ...ACTIVE, ordinal: { $gte: 0 } },
					{ projection: { _id: 0, ordinal: 1, eventId: 1, position: 1, generation: 1 } },
				)
				.sort({ position: 1 })
				.toArray();
			if (await isSealed(sessionId)) return [];
			return rows;
		},
		async markDeleted(sessionId, ordinals, generation) {
			if (ordinals.length === 0) return;
			const collection = await documents();
			const fence =
				generation == null ? {} : { $or: [{ generation: { $lte: generation } }, { generation: { $exists: false } }] };
			await collection.updateMany(
				{ sessionId, ordinal: { $in: [...ordinals] }, ...fence },
				{ $set: { isDeleted: true, ...(generation == null ? {} : { generation }) } },
			);
		},
		async sealSession(sessionId) {
			const collection = await documents();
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
					generation: 0,
				},
				{ upsert: true },
			);
			await collection.updateMany(
				{ sessionId, ordinal: { $ne: SESSION_SEAL_ORDINAL } },
				{ $set: { isDeleted: true, generation: SEALED_GENERATION } },
			);
		},
		isSealed,
	};
}
