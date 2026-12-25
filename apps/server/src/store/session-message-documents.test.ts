import { describe, expect, it } from "vitest";
import {
	createDocumentSessionMessageStore,
	type MessageDocument,
	type MessageDocumentCollection,
	MessageOrdinalConflictError,
} from "./session-message-documents.ts";
import type { SessionMessageRow } from "./session-messages.ts";
import { createMemorySessionMessageStore } from "./session-messages.ts";

function row(eventId: string, text: string): SessionMessageRow {
	return {
		sessionId: "sess_1",
		eventId,
		ordinal: 99,
		object: "message",
		status: "completed",
		role: "assistant",
		type: "message",
		createdAt: "2026-12-10T00:00:00.000Z",
		isError: null,
		contentJson: JSON.stringify([{ type: "text", text }]),
		metadataJson: null,
		rawJson: null,
		subjectId: "member_1",
		purpose: "experience",
		storedBytes: text.length,
		lastJobId: "job_1",
		syncedAt: "2026-12-10T00:00:00.000Z",
	};
}

function fakeCollection(): MessageDocumentCollection & { records: MessageDocument[]; sealed: Set<string> } {
	const records: MessageDocument[] = [];
	const sealed = new Set<string>();
	const watermarks = new Map<string, number>();
	const fingerprints = new Map<string, string>();
	const active = (item: MessageDocument) => !item.isDeleted;
	const guarded = (row: MessageDocument) =>
		sealed.has(row.sessionId) || (watermarks.get(row.sessionId) ?? 0) > row.generation
			? { ...row, isDeleted: true }
			: row;
	return {
		records,
		sealed,
		async put(input) {
			const record = guarded(input);
			const sameEvent = records.find((item) => item.sessionId === record.sessionId && item.eventId === record.eventId);
			if (sameEvent && sameEvent.ordinal !== record.ordinal) {
				if (sameEvent.generation <= record.generation)
					Object.assign(sameEvent, { ...record, ordinal: sameEvent.ordinal });
				return sameEvent.ordinal;
			}
			const index = records.findIndex((item) => item.sessionId === record.sessionId && item.ordinal === record.ordinal);
			if (index >= 0 && records[index]!.eventId !== record.eventId) throw new MessageOrdinalConflictError();
			if (index >= 0 && records[index]!.generation > record.generation) return record.ordinal;
			const next = { ...record };
			if (index >= 0) records[index] = next;
			else records.push(next);
			return record.ordinal;
		},
		async ordinalOf(sessionId, eventId) {
			return records.find((item) => item.sessionId === sessionId && item.eventId === eventId)?.ordinal ?? null;
		},
		async currentGeneration(sessionId) {
			return Math.max(
				watermarks.get(sessionId) ?? 0,
				...records.filter((row) => row.sessionId === sessionId).map((row) => row.generation),
			);
		},
		async positionOf(sessionId, eventId) {
			const row = records.find((item) => active(item) && item.sessionId === sessionId && item.eventId === eventId);
			return row?.position ?? row?.ordinal ?? null;
		},
		async maxOrdinal(sessionId) {
			const ordinals = records.filter((item) => item.sessionId === sessionId).map((item) => item.ordinal);
			return ordinals.length ? Math.max(...ordinals) : null;
		},
		async range(sessionId, afterOrdinal, limit) {
			return records
				.filter(
					(item) =>
						active(item) &&
						item.sessionId === sessionId &&
						(afterOrdinal == null || (item.position ?? item.ordinal) > afterOrdinal),
				)
				.sort((left, right) => (left.position ?? left.ordinal) - (right.position ?? right.ordinal))
				.slice(0, limit);
		},
		async keys(sessionId) {
			return records
				.filter((item) => active(item) && item.sessionId === sessionId)
				.sort((a, b) => (a.position ?? a.ordinal) - (b.position ?? b.ordinal))
				.map(({ ordinal, eventId, position, generation }) => ({
					ordinal,
					eventId,
					position: position ?? ordinal,
					generation,
				}));
		},
		async markDeleted(sessionId, ordinals, generation) {
			const drop = new Set(ordinals);
			for (const item of records) {
				if (item.sessionId !== sessionId || !drop.has(item.ordinal) || item.isDeleted) continue;
				if (generation != null && item.generation > generation) continue;
				item.isDeleted = true;
			}
		},
		async sealSession(sessionId) {
			sealed.add(sessionId);
			for (const item of records) {
				if (item.sessionId === sessionId && !item.isDeleted) item.isDeleted = true;
			}
		},
		async isSealed(sessionId) {
			return sealed.has(sessionId);
		},
		async superseded(sessionId, generation) {
			if ((watermarks.get(sessionId) ?? 0) > generation) return true;
			return records.some((item) => item.sessionId === sessionId && item.ordinal >= 0 && item.generation > generation);
		},
		async noteGeneration(sessionId, generation) {
			watermarks.set(sessionId, Math.max(watermarks.get(sessionId) ?? 0, generation));
		},
		async writeFingerprint(sessionId, fingerprint) {
			fingerprints.set(sessionId, fingerprint);
		},
		async readFingerprint(sessionId) {
			return fingerprints.get(sessionId) ?? null;
		},
	};
}

describe("MongoDB 消息正文", () => {
	it("已有消息覆盖原序号，新消息接在最大序号后面", async () => {
		const collection = fakeCollection();
		const store = createDocumentSessionMessageStore(collection);
		await store.upsert([row("evt_1", "第一句"), row("evt_2", "第二句")]);
		await store.upsert([row("evt_1", "改过的第一句"), row("evt_3", "第三句")]);
		expect(
			collection.records.map((item) => ({ eventId: item.eventId, ordinal: item.ordinal, content: item.content })),
		).toEqual([
			{ eventId: "evt_1", ordinal: 0, content: JSON.stringify([{ type: "text", text: "改过的第一句" }]) },
			{ eventId: "evt_2", ordinal: 1, content: JSON.stringify([{ type: "text", text: "第二句" }]) },
			{ eventId: "evt_3", ordinal: 2, content: JSON.stringify([{ type: "text", text: "第三句" }]) },
		]);
		const page = await store.page("sess_1", 1, 0);
		expect(page.map((item) => item.event_id)).toEqual(["evt_2"]);
	});

	it("完整副本的事件编号对不上时，中间缺条也能看出来", async () => {
		const store = createDocumentSessionMessageStore(fakeCollection());
		await store.upsert([row("evt_a", "一"), row("evt_b", "二"), row("evt_c", "三")]);
		expect(await store.matchesReplica("sess_1")).toBe(false);
		await store.rememberReplica("sess_1", ["evt_a", "evt_b", "evt_c"]);
		expect(await store.matchesReplica("sess_1")).toBe(true);
		await store.deleteMissing("sess_1", ["evt_a", "evt_c"]);
		expect(await store.matchesReplica("sess_1")).toBe(false);
		await expect(store.rememberReplica("sess_1", ["evt_c", "evt_a"])).rejects.toThrow("消息副本未完整写入");
		expect(await store.matchesReplica("sess_1")).toBe(false);
	});

	it("删缺与删会话只打 isDeleted，历史分页不再返回", async () => {
		const collection = fakeCollection();
		const store = createDocumentSessionMessageStore(collection);
		await store.upsert([row("evt_1", "留下"), row("evt_old", "去掉")]);
		await store.deleteMissing("sess_1", ["evt_1"]);
		expect(await collection.ordinalOf("sess_1", "evt_old")).toBe(1);
		expect(await store.ordinalOf("sess_1", "evt_old")).toBeNull();
		expect(await store.ordinalOf("sess_1", "evt_1")).toBe(0);
		expect((await store.page("sess_1", 10)).map((item) => item.event_id)).toEqual(["evt_1"]);
		expect(collection.records.find((item) => item.eventId === "evt_old")?.isDeleted).toBe(true);
		await store.deleteSession("sess_1");
		expect(collection.records).toHaveLength(2);
		expect(collection.records.every((item) => item.isDeleted)).toBe(true);
		expect(await store.page("sess_1", 10)).toEqual([]);
	});

	it("删缺后同 eventId 再次写入会复活；封印后迟到写入保持删除", async () => {
		const collection = fakeCollection();
		const store = createDocumentSessionMessageStore(collection);
		await store.upsert([row("evt_1", "旧文"), row("evt_2", "另一条")]);
		await store.deleteMissing("sess_1", ["evt_1"]);
		await store.upsert([row("evt_1", "新文")]);
		expect(collection.records.find((item) => item.eventId === "evt_1")).toEqual(
			expect.objectContaining({
				ordinal: 0,
				isDeleted: false,
				content: JSON.stringify([{ type: "text", text: "新文" }]),
			}),
		);
		await store.deleteSession("sess_1");
		await store.upsert([row("evt_1", "迟到")]);
		expect(collection.records.find((item) => item.eventId === "evt_1")?.isDeleted).toBe(true);
		expect(await store.page("sess_1", 10)).toEqual([]);
		expect(await collection.isSealed("sess_1")).toBe(true);
	});

	it("旧代次不能覆盖新正文，也不能删掉新代次的行", async () => {
		const collection = fakeCollection();
		const store = createDocumentSessionMessageStore(collection);
		await store.upsert([row("evt_a", "新"), row("evt_b", "乙")], 2);
		await store.upsert([row("evt_a", "旧")], 1);
		await store.deleteMissing("sess_1", ["evt_a"], 1);
		expect((await store.page("sess_1", 10)).map((item) => item.event_id)).toEqual(["evt_a", "evt_b"]);
		expect(collection.records.find((item) => item.eventId === "evt_a")?.content).toBe(
			JSON.stringify([{ type: "text", text: "新" }]),
		);
	});

	it("旧代次不能在新代次完成后再追加事件", async () => {
		const collection = fakeCollection();
		const store = createDocumentSessionMessageStore(collection);
		await store.upsert([row("evt_new", "新"), row("evt_b", "乙")], 2);
		await store.upsert([row("evt_old", "旧")], 1);
		expect((await store.page("sess_1", 10)).map((item) => item.event_id)).toEqual(["evt_new", "evt_b"]);
		expect(collection.records.map((item) => item.eventId)).toEqual(["evt_new", "evt_b"]);
	});

	it("空列表删缺会记下代次，旧代次不能把已删正文写回来", async () => {
		const collection = fakeCollection();
		const store = createDocumentSessionMessageStore(collection);
		await store.upsert([row("evt_old", "旧")], 1);
		await store.deleteMissing("sess_1", [], 2);
		await store.upsert([row("evt_old", "复活")], 1);
		expect(await store.page("sess_1", 10)).toEqual([]);
		expect(collection.records.find((item) => item.eventId === "evt_old")?.isDeleted).toBe(true);
	});

	it("封印完成后再落地的写入保持删除，读取始终为空", async () => {
		const collection = fakeCollection();
		const store = createDocumentSessionMessageStore(collection);
		await store.upsert([row("evt_1", "已有")]);
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let entered!: () => void;
		const started = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const original = collection.put.bind(collection);
		collection.put = async (record) => {
			if (record.eventId === "evt_1" && record.content.includes("更新")) {
				entered();
				await gate;
			}
			return original(record);
		};
		const writing = store.upsert([row("evt_1", "更新"), row("evt_new", "新增")]);
		await started;
		await store.deleteSession("sess_1");
		release();
		await writing;
		expect(collection.records.find((item) => item.eventId === "evt_1")?.isDeleted).toBe(true);
		expect(collection.records.find((item) => item.eventId === "evt_new")?.isDeleted).toBe(true);
		expect(await store.page("sess_1", 10)).toEqual([]);
	});

	it("序号被占用后改写到空位，两条都保留", async () => {
		const collection = fakeCollection();
		const store = createDocumentSessionMessageStore(collection);
		await store.upsert([row("evt_a", "甲")]);
		const original = collection.put.bind(collection);
		let conflicts = 0;
		collection.put = async (record) => {
			if (record.eventId === "evt_c" && conflicts === 0) {
				conflicts += 1;
				throw new MessageOrdinalConflictError();
			}
			return original(record);
		};
		await store.upsert([row("evt_b", "乙"), row("evt_c", "丙")]);
		expect(conflicts).toBe(1);
		expect((await store.page("sess_1", 10)).map((item) => item.event_id).sort()).toEqual(["evt_a", "evt_b", "evt_c"]);
	});

	it("两个新事件抢到同一序号时都保留", async () => {
		const collection = fakeCollection();
		const store = createDocumentSessionMessageStore(collection);
		await store.upsert([row("evt_a", "甲")]);
		await Promise.all([store.upsert([row("evt_b", "乙")], 1), store.upsert([row("evt_c", "丙")], 1)]);
		expect((await store.page("sess_1", 10)).map((item) => item.event_id).sort()).toEqual(["evt_a", "evt_b", "evt_c"]);
	});

	it("重叠写入时更高代次的新事件不会被丢掉", async () => {
		const collection = fakeCollection();
		const store = createDocumentSessionMessageStore(collection);
		await store.upsert([row("evt_a", "甲")]);
		await Promise.all([store.upsert([row("evt_low", "低")], 1), store.upsert([row("evt_high", "高")], 2)]);
		expect((await store.page("sess_1", 10)).map((item) => item.event_id)).toContain("evt_high");
	});

	it("内存库里两个新事件抢到同一序号时都保留", async () => {
		const store = createMemorySessionMessageStore();
		await store.upsert([row("evt_a", "甲")]);
		await Promise.all([store.upsert([row("evt_b", "乙")], 1), store.upsert([row("evt_c", "丙")], 1)]);
		expect((await store.page("sess_1", 10)).map((item) => item.event_id).sort()).toEqual(["evt_a", "evt_b", "evt_c"]);
	});
});
