import { describe, expect, it } from "vitest";
import {
	createDocumentSessionMessageStore,
	type MessageDocument,
	type MessageDocumentCollection,
} from "./session-message-documents.ts";
import type { SessionMessageRow } from "./session-messages.ts";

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

function fakeCollection(): MessageDocumentCollection & { records: MessageDocument[] } {
	const records: MessageDocument[] = [];
	return {
		records,
		async put(record) {
			const index = records.findIndex((item) => item.sessionId === record.sessionId && item.ordinal === record.ordinal);
			if (index >= 0) records[index] = record;
			else records.push(record);
		},
		async ordinalOf(sessionId, eventId) {
			return records.find((item) => item.sessionId === sessionId && item.eventId === eventId)?.ordinal ?? null;
		},
		async maxOrdinal(sessionId) {
			const ordinals = records.filter((item) => item.sessionId === sessionId).map((item) => item.ordinal);
			return ordinals.length ? Math.max(...ordinals) : null;
		},
		async range(sessionId, afterOrdinal, limit) {
			return records
				.filter((item) => item.sessionId === sessionId && (afterOrdinal == null || item.ordinal > afterOrdinal))
				.sort((left, right) => left.ordinal - right.ordinal)
				.slice(0, limit);
		},
		async keys(sessionId) {
			return records
				.filter((item) => item.sessionId === sessionId)
				.map((item) => ({ ordinal: item.ordinal, eventId: item.eventId }));
		},
		async deleteOrdinals(sessionId, ordinals) {
			const drop = new Set(ordinals);
			for (let index = records.length - 1; index >= 0; index -= 1) {
				const item = records[index];
				if (item && item.sessionId === sessionId && drop.has(item.ordinal)) records.splice(index, 1);
			}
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

	it("删掉云上已经没有的消息，并按会话清掉全部正文", async () => {
		const collection = fakeCollection();
		const store = createDocumentSessionMessageStore(collection);
		await store.upsert([row("evt_1", "留下"), row("evt_old", "去掉")]);
		await store.deleteMissing("sess_1", ["evt_1"]);
		expect(await store.ordinalOf("sess_1", "evt_old")).toBeNull();
		expect(await store.ordinalOf("sess_1", "evt_1")).toBe(0);
		await store.deleteSession("sess_1");
		expect(collection.records).toEqual([]);
	});
});
