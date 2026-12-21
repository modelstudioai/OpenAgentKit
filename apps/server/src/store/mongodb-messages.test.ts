import { type Db, MongoClient } from "mongodb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMongoMessageCollection } from "./mongodb-messages.ts";
import type { MessageDocument } from "./session-message-documents.ts";

const sessionId = "session";

function message(eventId: string, generation: number, ordinal: number, position = ordinal): MessageDocument {
	return {
		sessionId,
		eventId,
		generation,
		ordinal,
		position,
		type: "message",
		role: "assistant",
		raw: null,
		content: eventId,
		createdAt: "2026-12-10T00:00:00.000Z",
		storedBytes: 1,
		isDeleted: false,
	};
}

type Query = Record<string, unknown>;
type Update = { $set?: Partial<MessageDocument>; $setOnInsert?: MessageDocument; $max?: { generation: number } };

function compare(value: unknown, condition: unknown) {
	if (!condition || typeof condition !== "object") return value === condition;
	if ("$exists" in condition) return (value !== undefined) === condition.$exists;
	if ("$ne" in condition) return value !== condition.$ne;
	if ("$lt" in condition) return Number(value) < Number(condition.$lt);
	if ("$lte" in condition) return Number(value) <= Number(condition.$lte);
	if ("$gt" in condition) return Number(value) > Number(condition.$gt);
	if ("$gte" in condition) return Number(value) >= Number(condition.$gte);
	if ("$in" in condition) return (condition.$in as unknown[]).includes(value);
	throw new Error("驱动替身未覆盖该条件");
}

/** 只解释本适配器使用的查询条件。每条写命令落地时重新匹配，模拟请求在途时插入另一次操作。 */
function matches(row: MessageDocument, query: Query): boolean {
	return Object.entries(query).every(([key, condition]) => {
		if (key === "$or") return (condition as Query[]).some((part) => matches(row, part));
		return compare(row[key as keyof MessageDocument], condition);
	});
}

function fixture() {
	const records: MessageDocument[] = [];
	const find = (query: Query) => {
		let list = records.filter((record) => matches(record, query));
		return {
			sort(by: Record<string, number>) {
				const [key, direction] = Object.entries(by)[0]!;
				const value = (item: MessageDocument) => Number(item[key as keyof MessageDocument]);
				list.sort((a, b) => direction * (value(a) - value(b)));
				return this;
			},
			limit(n: number) {
				list = list.slice(0, n);
				return this;
			},
			toArray: async () => structuredClone(list),
			next: async () => structuredClone(list[0] ?? null),
		};
	};
	const driver = {
		createIndexes: async () => {},
		find,
		findOne(query: Query, options?: { sort?: Record<string, number> }) {
			const cursor = find(query);
			return (options?.sort ? cursor.sort(options.sort) : cursor).next();
		},
		async replaceOne(query: Query, row: MessageDocument, options?: { upsert: boolean }) {
			const index = records.findIndex((record) => matches(record, query));
			if (index >= 0) records[index] = { ...row };
			else if (options?.upsert) records.push({ ...row });
			return { matchedCount: Number(index >= 0) };
		},
		async insertOne(row: MessageDocument) {
			records.push({ ...row });
		},
		async updateOne(query: Query, update: Update, options?: { upsert: boolean }) {
			let row = records.find((record) => matches(record, query));
			if (!row && options?.upsert && update.$setOnInsert) {
				row = { ...update.$setOnInsert };
				records.push(row);
			}
			if (!row) return { matchedCount: 0 };
			Object.assign(row, update.$set);
			if (update.$max) row.generation = Math.max(row.generation ?? 0, update.$max.generation);
			return { matchedCount: 1 };
		},
		async updateMany(query: Query, update: Update) {
			for (const row of records) {
				if (matches(row, query)) Object.assign(row, update.$set);
			}
		},
	};
	vi.spyOn(MongoClient.prototype, "connect").mockImplementation(async function (this: MongoClient) {
		return this;
	});
	vi.spyOn(MongoClient.prototype, "db").mockReturnValue({ collection: () => driver } as unknown as Db);
	const collection = createMongoMessageCollection("mongodb://db.example.test/kit");
	return { collection, driver, records };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("MongoDB 副本并发写入", () => {
	it("旧代次替换命令在新一轮删缺后落地，响应返回前也不能复活已移除的事件", async () => {
		const { collection, driver, records } = fixture();
		await collection.put(message("c", 1, 2));
		const replace = driver.replaceOne;
		vi.spyOn(driver, "replaceOne").mockImplementationOnce(async (...args) => {
			await collection.put(message("a", 3, 0));
			await collection.put(message("b", 3, 1));
			await collection.noteGeneration(sessionId, 3);
			const result = await replace(...args);
			expect(records.find((row) => row.eventId === "c")).toMatchObject({ generation: 3, isDeleted: true });
			expect((await collection.range(sessionId, 0, 10)).map((row) => row.eventId)).toEqual(["b"]);
			return result;
		});
		await collection.put(message("c", 2, 2));
		expect((await collection.keys(sessionId)).map((row) => row.eventId)).toEqual(["a", "b"]);
	});

	it.each(["删缺", "封印"])("激活命令发出后发生%s，旧命令到达时仍需匹配暂存行的代次", async (action) => {
		const { collection, driver, records } = fixture();
		const update = driver.updateOne;
		vi.spyOn(driver, "updateOne").mockImplementationOnce(async (...args) => {
			expect(records[0]).toMatchObject({ eventId: "late", isDeleted: true });
			if (action === "封印") await collection.sealSession(sessionId);
			else await collection.noteGeneration(sessionId, 2);
			return update(...args);
		});
		await collection.put(message("late", 1, 0));
		expect(driver.updateOne).toHaveBeenCalled();
		expect(records[0]?.isDeleted).toBe(true);
		expect(await collection.range(sessionId, undefined, 10)).toEqual([]);
	});

	it("新增正文晚于封印落地且回执丢失，不依赖失败后的补偿", async () => {
		const { collection, driver, records } = fixture();
		const insert = driver.insertOne;
		vi.spyOn(driver, "insertOne").mockImplementationOnce(async (row) => {
			await collection.sealSession(sessionId);
			await insert(row);
			throw new Error("回执丢失");
		});
		await expect(collection.put(message("late", 1, 0))).rejects.toThrow("回执丢失");
		expect(records.find((row) => row.eventId === "late")?.isDeleted).toBe(true);
		await expect(collection.currentGeneration(sessionId)).rejects.toThrow("已封印");
	});

	it("正文替换晚于封印到达且回执丢失，原正文及其删除标记均保留", async () => {
		const { collection, driver, records } = fixture();
		await collection.put(message("c", 1, 0));
		const replace = driver.replaceOne;
		vi.spyOn(driver, "replaceOne").mockImplementationOnce(async (...args) => {
			await collection.sealSession(sessionId);
			await replace(...args);
			throw new Error("回执丢失");
		});
		await expect(collection.put({ ...message("c", 2, 0), content: "late" })).rejects.toThrow("回执丢失");
		expect(records[0]).toMatchObject({ content: "c", isDeleted: true });
		expect(await collection.range(sessionId, undefined, 10)).toEqual([]);
	});

	it("仅允许当前水位发布指纹，恢复时也要计入尚未发布的更高代次", async () => {
		const { collection } = fixture();
		await collection.writeFingerprint(sessionId, "initial");
		expect(await collection.readFingerprint(sessionId)).toBe("initial");
		await collection.noteGeneration(sessionId, 2);
		await collection.writeFingerprint(sessionId, "old", 2);
		await collection.noteGeneration(sessionId, 3);
		expect(await collection.readFingerprint(sessionId)).toBeNull();
		await collection.writeFingerprint(sessionId, "new", 3);
		await expect(collection.writeFingerprint(sessionId, "late", 2)).rejects.toThrow("代次已失效");
		expect(await collection.readFingerprint(sessionId)).toBe("new");
		expect(await collection.currentGeneration(sessionId)).toBe(3);
		await collection.put(message("growing", 5, 0));
		expect(await collection.currentGeneration(sessionId)).toBe(5);
	});

	it("补回中间事件后以云端位置读后续页，物理序号保持不变", async () => {
		const { collection } = fixture();
		await collection.put(message("a", 2, 0));
		await collection.put(message("c", 2, 1, 2));
		await collection.put(message("b", 2, 2, 1));
		expect(await collection.ordinalOf(sessionId, "b")).toBe(2);
		expect(await collection.positionOf(sessionId, "b")).toBe(1);
		expect((await collection.keys(sessionId)).map((row) => row.eventId)).toEqual(["a", "b", "c"]);
		expect((await collection.range(sessionId, 0, 2)).map((row) => row.eventId)).toEqual(["b", "c"]);
		await collection.markDeleted(sessionId, [2], 3);
		expect(await collection.positionOf(sessionId, "b")).toBeNull();
		expect(await collection.currentGeneration(sessionId)).toBe(3);
	});
});
