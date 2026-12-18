import { createHash } from "node:crypto";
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

export const MESSAGE_STORE_UNCONFIGURED = "会话消息存储未配置";

export function messageStoreUnavailable(): never {
	throw new KitError("internal", MESSAGE_STORE_UNCONFIGURED);
}

/** 完整副本的事件编号指纹。顺序无关，同一编号只计一次，用来发现中间缺条或多条。 */
export function replicaFingerprint(eventIds: readonly string[]): string {
	return createHash("sha256")
		.update([...new Set(eventIds)].sort().join("\n"))
		.digest("hex");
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
		ordinal: row.ordinal,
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
	ordinalOf(sessionId: string, eventId: string): Promise<number | null>;
	/** 当前库里未删除、且会话未封印的正文。 */
	hasVisible(sessionId: string, eventId: string): Promise<boolean>;
	/** 记下这次完整副本的事件编号。 */
	rememberReplica(sessionId: string, eventIds: readonly string[]): Promise<void>;
	/** 可见事件编号与上次完整副本一致。没有指纹时返回 false。 */
	matchesReplica(sessionId: string): Promise<boolean>;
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
	const store: SessionMessageStore = {
		configured: true,
		async upsert(rows, generation = 0) {
			const placed = await assignOrdinals(
				rows,
				(sessionId, eventId) => store.ordinalOf(sessionId, eventId),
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
					found.watermark > generation ||
					[...found.byEvent.values()].some((entry) => entry.generation > generation);
				if (superseded) continue;
				let ordinal = row.ordinal;
				const taken = (candidate: number) =>
					[...found.byEvent.values()].some((entry) => entry.row.eventId !== row.eventId && entry.row.ordinal === candidate);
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
			const rows = [...(sessions.get(sessionId)?.byEvent.values() ?? [])]
				.filter((entry) => active(entry) && (afterOrdinal == null || entry.row.ordinal > afterOrdinal))
				.map((entry) => entry.row)
				.sort((left, right) => left.ordinal - right.ordinal || left.eventId.localeCompare(right.eventId));
			return rows.slice(0, limit).map(toStoredMessage);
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
			return sessions.get(sessionId)?.byEvent.get(eventId)?.row.ordinal ?? null;
		},
		async hasVisible(sessionId, eventId) {
			if (sealed.has(sessionId)) return false;
			const entry = sessions.get(sessionId)?.byEvent.get(eventId);
			return Boolean(entry && !entry.isDeleted);
		},
		async rememberReplica(sessionId, eventIds) {
			bucket(sessionId).fingerprint = replicaFingerprint(eventIds);
		},
		async matchesReplica(sessionId) {
			if (sealed.has(sessionId)) return false;
			const found = sessions.get(sessionId);
			if (!found?.fingerprint) return false;
			const visible = [...found.byEvent.values()].filter((entry) => !entry.isDeleted).map((entry) => entry.row.eventId);
			return replicaFingerprint(visible) === found.fingerprint;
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
		rememberReplica() {
			return Promise.reject(new KitError("internal", MESSAGE_STORE_UNCONFIGURED));
		},
		matchesReplica() {
			return Promise.reject(new KitError("internal", MESSAGE_STORE_UNCONFIGURED));
		},
	};
}
