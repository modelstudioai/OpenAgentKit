import { createHash, randomUUID } from "node:crypto";
import { KitError } from "@openagentkit/sdk/protocol";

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
	/** 本轮 Provider 列表中的位置。物理 ordinal 保持稳定。 */
	position?: number;
	subjectId: string;
	purpose: string;
	storedBytes: number;
	lastJobId: string;
	syncedAt: string;
}

export interface StoredSessionMessage {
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
}

/** 游标绑定一次完整的回放，不暴露内部发布标记。 */
export function cursorVersion(revision: string) {
	return createHash("sha256").update(revision).digest("hex");
}

export function encodeMessageCursor(ordinal: number, revision: string) {
	return `kitm1.${ordinal}.${cursorVersion(revision)}`;
}

export function decodeMessageCursor(token: string) {
	const match = /^kitm1\.(\d+)\.([a-f0-9]{64})$/.exec(token);
	if (!match || !Number.isSafeInteger(Number(match[1]))) return null;
	return { ordinal: Number(match[1]), version: match[2] };
}

export const MESSAGE_STORE_UNCONFIGURED = "会话消息存储未配置";

export function messageStoreUnavailable(): never {
	throw new KitError("internal", MESSAGE_STORE_UNCONFIGURED);
}

function orderedDigest(eventIds: readonly string[]) {
	return createHash("sha256").update(JSON.stringify(eventIds)).digest("hex");
}

/** 同一编号的内容可能仍在增长，即使编号不变，重建也分配新版本。 */
export function replicaRevision(eventIds: readonly string[], generation: number) {
	return `${generation}.${randomUUID()}.${orderedDigest([...new Set(eventIds)])}`;
}

export interface ReplicaKey {
	eventId: string;
	ordinal: number;
	position?: number;
	generation?: number;
}

/** 按回放顺序核对代次、位置和编号。 */
export function verifyReplica(keys: ReplicaKey[], revision: string) {
	const [generation, nonce, digest] = revision.split(".");
	if (!nonce || !digest) return false;
	if (keys.some((key, i) => key.position !== i || key.generation !== Number(generation))) return false;
	return orderedDigest(keys.map((key) => key.eventId)) === digest;
}

/**
 * 已有 event_id 保持原序号。新事件取当前最大序号加一。
 * 调用方传入的 ordinal 不参与落点，避免整段重排把主键写到另一行上。
 */

export async function assignOrdinals(
	rows: readonly SessionMessageRow[],
	ordinalOf: (sessionId: string, eventId: string) => Promise<number | null>,
	maxOrdinal: (sessionId: string) => Promise<number | null>,
): Promise<SessionMessageRow[]> {
	const placed: SessionMessageRow[] = [];
	const next = new Map<string, number>();
	for (const row of rows) {
		const existing = await ordinalOf(row.sessionId, row.eventId);
		let ordinal = existing;
		if (ordinal == null) {
			const cursor = next.get(row.sessionId);
			const base = cursor ?? (await maxOrdinal(row.sessionId)) ?? -1;
			ordinal = base + 1;
			next.set(row.sessionId, ordinal);
		}
		placed.push({ ...row, ordinal });
	}
	return placed;
}

export function toStoredMessage(row: SessionMessageRow): StoredSessionMessage {
	return {
		event_id: row.eventId,
		ordinal: row.position ?? row.ordinal,
		object: row.object,
		status: row.status,
		role: row.role,
		type: row.type,
		created_at: row.createdAt,
		is_error: row.isError,
		content_json: row.contentJson,
		metadata_json: row.metadataJson,
		raw_json: row.rawJson,
	};
}

export interface SessionMessageStore {
	readonly configured: boolean;
	/** generation 更小的写入不能覆盖已有更高代次。缺省 0，供直接写入的测试使用。 */
	upsert(rows: SessionMessageRow[], generation?: number): Promise<void>;
	page(sessionId: string, limit: number, afterOrdinal?: number): Promise<StoredSessionMessage[]>;
	/** 只删除不高于本次代次的缺席行。缺省不限代次。 */
	deleteMissing(sessionId: string, seenIds: readonly string[], generation?: number): Promise<void>;
	deleteSession(sessionId: string): Promise<void>;
	/** 已发布的可见事件在回放中的位置，供 after_id 使用。 */
	ordinalOf(sessionId: string, eventId: string): Promise<number | null>;
	/** 当前库里未删除、且会话未封印的正文。 */
	hasVisible(sessionId: string, eventId: string): Promise<boolean>;
	/** 恢复旧 SQL 备份时，下一次写入仍须超过消息库实际代次。 */
	currentGeneration(sessionId: string): Promise<number>;
	/** 核对本轮写入结果后发布。版本同时写入 SQL，跨库恢复时必须一致。 */
	rememberReplica(sessionId: string, eventIds: readonly string[], generation?: number): Promise<string>;
	revision(sessionId: string): Promise<string | null>;
	matchesReplica(sessionId: string, expected?: string): Promise<boolean>;
}

interface MemoryEntry {
	row: SessionMessageRow;
	isDeleted: boolean;
	generation: number;
}

interface MemoryBucket {
	byEvent: Map<string, MemoryEntry>;
	/** 已完成删缺的最高代次。空列表没有正文行，靠它挡住旧代次复活。 */
	watermark: number;
	fingerprint: string | null;
}

/** 单测和本地服务替身。不连接 MongoDB。删除只打标记。 */
export function createMemorySessionMessageStore(): SessionMessageStore {
	const sessions = new Map<string, MemoryBucket>();
	const sealed = new Set<string>();
	const bucket = (sessionId: string) => {
		let found = sessions.get(sessionId);
		if (!found) {
			found = { byEvent: new Map(), watermark: 0, fingerprint: null };
			sessions.set(sessionId, found);
		}
		return found;
	};
	const active = (entry: MemoryEntry | undefined) => entry && !entry.isDeleted;
	const ordered = (sessionId: string) =>
		[...(sessions.get(sessionId)?.byEvent.values() ?? [])]
			.filter(active)
			.sort((a, b) => (a.row.position ?? a.row.ordinal) - (b.row.position ?? b.row.ordinal));
	const keys = (sessionId: string) =>
		ordered(sessionId).map(({ row, generation }) => ({
			eventId: row.eventId,
			ordinal: row.ordinal,
			position: row.position ?? row.ordinal,
			generation,
		}));
	const store: SessionMessageStore = {
		configured: true,
		async upsert(rows, generation = 0) {
			const placed = await assignOrdinals(
				rows,
				async (sessionId, eventId) => sessions.get(sessionId)?.byEvent.get(eventId)?.row.ordinal ?? null,
				async (sessionId) => {
					const values = [...(sessions.get(sessionId)?.byEvent.values() ?? [])];
					if (values.length === 0) return null;
					return Math.max(...values.map((entry) => entry.row.ordinal));
				},
			);
			for (const row of placed) {
				const found = bucket(row.sessionId);
				// 更高水位或任一更高代次都说明本会话已经被接管，不能再追加。
				const superseded =
					found.watermark > generation || [...found.byEvent.values()].some((entry) => entry.generation > generation);
				if (superseded) continue;
				let ordinal = row.ordinal;
				const taken = (candidate: number) =>
					[...found.byEvent.values()].some(
						(entry) => entry.row.eventId !== row.eventId && entry.row.ordinal === candidate,
					);
				while (taken(ordinal)) {
					const values = [...found.byEvent.values()];
					ordinal = Math.max(...values.map((entry) => entry.row.ordinal)) + 1;
				}
				found.byEvent.set(row.eventId, {
					row: { ...row, ordinal },
					isDeleted: sealed.has(row.sessionId),
					generation,
				});
			}
		},
		async page(sessionId, limit, afterOrdinal) {
			if (sealed.has(sessionId)) return [];
			return ordered(sessionId)
				.filter(({ row }) => afterOrdinal == null || (row.position ?? row.ordinal) > afterOrdinal)
				.slice(0, limit)
				.map(({ row }) => toStoredMessage(row));
		},
		async deleteMissing(sessionId, seenIds, generation = Number.POSITIVE_INFINITY) {
			if (!Number.isFinite(generation) && !sessions.has(sessionId)) return;
			const found = bucket(sessionId);
			if (Number.isFinite(generation)) found.watermark = Math.max(found.watermark, generation);
			const seen = new Set(seenIds);
			for (const [eventId, entry] of found.byEvent) {
				if (!seen.has(eventId) && !entry.isDeleted && entry.generation <= generation)
					found.byEvent.set(eventId, { ...entry, isDeleted: true });
			}
		},
		async deleteSession(sessionId) {
			sealed.add(sessionId);
			const found = sessions.get(sessionId);
			if (!found) return;
			for (const [eventId, entry] of found.byEvent) {
				if (!entry.isDeleted) found.byEvent.set(eventId, { ...entry, isDeleted: true });
			}
		},
		async ordinalOf(sessionId, eventId) {
			const entry = sessions.get(sessionId)?.byEvent.get(eventId);
			if (sealed.has(sessionId) || !entry || entry.isDeleted) return null;
			return entry.row.position ?? entry.row.ordinal;
		},
		async hasVisible(sessionId, eventId) {
			if (sealed.has(sessionId)) return false;
			const entry = sessions.get(sessionId)?.byEvent.get(eventId);
			return Boolean(entry && !entry.isDeleted);
		},
		async currentGeneration(sessionId) {
			if (sealed.has(sessionId)) throw new Error("会话已封印");
			const found = bucket(sessionId);
			let max = found.watermark;
			for (const entry of found.byEvent.values()) max = Math.max(max, entry.generation);
			return max;
		},
		async rememberReplica(sessionId, eventIds, generation = 0) {
			const revision = replicaRevision(eventIds, generation);
			const found = bucket(sessionId);
			if (sealed.has(sessionId) || found.watermark !== generation || !verifyReplica(keys(sessionId), revision))
				throw new Error("消息副本未完整写入");
			found.fingerprint = revision;
			return revision;
		},
		async revision(sessionId) {
			const saved = sessions.get(sessionId)?.fingerprint;
			if (!saved || sealed.has(sessionId)) return null;
			return saved.startsWith(`${await store.currentGeneration(sessionId)}.`) ? saved : null;
		},
		async matchesReplica(sessionId, expected) {
			const saved = await store.revision(sessionId);
			return Boolean(saved && (!expected || expected === saved) && verifyReplica(keys(sessionId), saved));
		},
	};
	return store;
}

/** 未配置 MongoDB。对该存储的读写会失败；员工历史改读 Provider。删除是空操作，避免挡住关系库里的会话删除。 */
export function createUnavailableSessionMessageStore(): SessionMessageStore {
	return {
		configured: false,
		upsert() {
			return Promise.reject(new KitError("internal", MESSAGE_STORE_UNCONFIGURED));
		},
		page() {
			return Promise.reject(new KitError("internal", MESSAGE_STORE_UNCONFIGURED));
		},
		deleteMissing() {
			return Promise.reject(new KitError("internal", MESSAGE_STORE_UNCONFIGURED));
		},
		async deleteSession() {},
		ordinalOf() {
			return Promise.reject(new KitError("internal", MESSAGE_STORE_UNCONFIGURED));
		},
		hasVisible() {
			return Promise.reject(new KitError("internal", MESSAGE_STORE_UNCONFIGURED));
		},
		currentGeneration() {
			return Promise.reject(new KitError("internal", MESSAGE_STORE_UNCONFIGURED));
		},
		revision() {
			return Promise.reject(new KitError("internal", MESSAGE_STORE_UNCONFIGURED));
		},
		rememberReplica() {
			return Promise.reject(new KitError("internal", MESSAGE_STORE_UNCONFIGURED));
		},
		matchesReplica() {
			return Promise.reject(new KitError("internal", MESSAGE_STORE_UNCONFIGURED));
		},
	};
}
