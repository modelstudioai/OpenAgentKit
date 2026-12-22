import { describe, expect, it } from "vitest";
import {
	KitError,
	mergeChatEvent,
	mergeEventSnapshots,
	reconcileChatPartial,
	reconcileSnapshotHistory,
	reconcileUnorderedSnapshot,
	type SessionEvent,
	sameSnapshot,
	snapshotConflict,
	snapshotFingerprint,
} from "./index.ts";

const update = (metadata?: SessionEvent["metadata"]): SessionEvent => ({
	type: "session_updated",
	event_id: "update",
	...(metadata && { metadata }),
});

describe("严格协议快照", () => {
	it.each([undefined, {}, { event_status: "completed", extra: null }])(
		"空序号和缺失双向去重，保留其他空值和原始输入 %j",
		(fields) => {
			const missing = update(fields);
			const empty = update({ ...fields, sequence_number: null });
			for (const [previous, incoming] of [
				[empty, missing],
				[missing, empty],
			] as const) {
				expect(sameSnapshot(previous, incoming)).toBe(true);
				expect(reconcileUnorderedSnapshot(previous, incoming)).toBe(previous);
				expect(reconcileSnapshotHistory([previous], [{ event: incoming }])).toEqual([{ event: previous }]);
			}
			expect(empty.metadata).toEqual({ ...fields, sequence_number: null });
			expect(missing.metadata).toEqual(fields);
		},
	);

	it("空序号不覆盖有效 0，指纹忽略对象键顺序和空序号，保留其他空值", () => {
		const zero = update({ sequence_number: 0, extra: null });
		const empty = update({ sequence_number: null, extra: null });
		expect(reconcileUnorderedSnapshot(zero, empty)).toBe(zero);
		expect(mergeEventSnapshots(zero, empty)).toBe(zero);
		expect(mergeEventSnapshots(empty, zero)).toEqual(zero);
		expect(snapshotFingerprint(empty)).toBe(snapshotFingerprint(update({ extra: null })));
		expect(snapshotFingerprint(empty)).not.toBe(snapshotFingerprint(zero));
		expect(snapshotFingerprint(empty)).not.toBe(snapshotFingerprint(update()));
		expect(snapshotFingerprint(zero)).toBe(snapshotFingerprint(update({ extra: null, sequence_number: 0 })));
	});

	it.each([
		[update({ sequence_number: 0 }), update({ sequence_number: 1 })],
		[update(), update({ sequence_number: 0 })],
		[update(), update({ other: null, sequence_number: null })],
		[update({ status: "idle" }), update({ status: "running" })],
		[update({ arguments: {} }), update({ arguments: { sequence_number: null } })],
	])("无序的有效字段冲突仍使用公开 KitError", (previous, incoming) => {
		expect(sameSnapshot(previous, incoming)).toBe(false);
		const resolve = () => reconcileUnorderedSnapshot(previous, incoming);
		expect(resolve).toThrow(KitError);
		expect(resolve).toThrow(expect.objectContaining({ code: "provider_error", status: 502, retryable: false }));
		expect(resolve).toThrow(snapshotConflict().message);
	});
});

describe.each(["message", "reasoning"])("共用 %s 合并", (type) => {
	const text = (value: string, status = "in_progress"): SessionEvent => ({
		type,
		event_id: "e",
		role: "assistant",
		content: [{ type: "text", text: value }],
		metadata: { event_status: status },
	});

	it("流内改写允许缩短，空内容保留原文，完成后忽略迟到分片", () => {
		const long = text("ABC");
		const short = text("AB");
		expect(mergeChatEvent(long, short)).toEqual(short);
		expect(mergeChatEvent(long, text(""))).toBe(long);
		expect(mergeChatEvent(long, { ...short, content: [] })).toBe(long);
		const closed = mergeChatEvent(long, { type, metadata: { event_status: "completed" } });
		expect(closed).toEqual(text("ABC", "completed"));
		const final = mergeChatEvent(closed, text("AB", "completed"));
		expect(final).toEqual(text("AB", "completed"));
		expect(mergeChatEvent(final, long)).toBe(final);
		expect(mergeChatEvent(final, text("AB", "completed"))).toBe(final);
		expect(mergeEventSnapshots(long, text(""))).toEqual(text(""));
	});

	it("只协调同事件、同线程、结构一致的生成中助手纯文本", () => {
		const long = text("ABC");
		const short = text("AB");
		expect(reconcileChatPartial(long, short)).toEqual({ status: "resolved", event: long });
		expect(reconcileChatPartial(short, long)).toEqual({ status: "resolved", event: long });
		expect(reconcileChatPartial(long, text("AX"))).toEqual({ status: "pending", event: long });
		const thread = { ...short, metadata: { ...short.metadata, thread_id: "other" } };
		expect(reconcileChatPartial(long, thread).status).toBe("incompatible");
		const split = { ...short, content: [...(short.content ?? []), { type: "text", text: "ABC" }] };
		expect(reconcileChatPartial(long, split).status).toBe("incompatible");
		for (const event of [
			text("AB", "completed"),
			{ ...short, role: "user" },
			{ ...short, event_id: "other" },
			{ ...short, is_error: true },
			{ ...short, content: [{ type: "data", data: { text: "AB" } }] },
		]) {
			expect(reconcileChatPartial(long, event)).toEqual({ status: "unrelated", event: long });
		}
		expect(short).toEqual(text("AB"));
	});
});
