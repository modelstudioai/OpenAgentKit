import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventsPage, SessionEvent } from "../protocol/index.ts";
import type { ChatProvider, StreamSessionOptions } from "../providers/contract.ts";
import { createChatController } from "./controller.ts";
import { mergeChatPages } from "./snapshot-recovery.ts";

const message = (text: string, status = "completed"): SessionEvent => ({
	event_id: "answer",
	type: "message",
	role: "assistant",
	content: [{ type: "text", text }],
	metadata: { event_status: status },
});

function connect() {
	let stream!: StreamSessionOptions;
	let reply!: (page: EventsPage) => void;
	const list = vi.fn<NonNullable<ChatProvider["listEvents"]>>(
		() =>
			new Promise((resolve) => {
				reply = resolve;
			}),
	);
	const controller = createChatController(
		{
			listEvents: list,
			stream: (_, options = {}) =>
				new Promise((resolve) => {
					stream = options;
					options.signal?.addEventListener("abort", () => resolve(), { once: true });
				}),
			sendMessage: vi.fn(),
			interrupt: vi.fn(),
			toolApprovals: vi.fn(),
			submitToolApproval: vi.fn(),
		},
		"s",
	);
	const ready = controller.connect();
	stream.onReady?.({ sessionId: "s", replayed: 0 });
	return {
		controller,
		ready,
		list,
		event: (event: SessionEvent, cursor = "epoch:1") => stream.onEvent?.(event, cursor),
		async page(data: SessionEvent[], next: string | null = null) {
			reply({ data, next_page_token: next });
			await vi.advanceTimersByTimeAsync(0);
		},
	};
}

describe("历史与实时按事件 ID 合并", () => {
	let f: ReturnType<typeof connect>;
	beforeEach(() => {
		vi.useFakeTimers();
		f = connect();
	});
	afterEach(async () => {
		f.controller.dispose();
		await f.ready.catch(() => undefined);
		vi.useRealTimers();
	});

	it.each([
		["auto", true],
		["auto", false],
		["glm-5.1", true],
		["glm-5.1", false],
	] as const)("切换 %s，SSE 在前 %s，空序号与缺失等价，补拉无需重试", async (model, streamFirst) => {
		const update: SessionEvent = {
			event_id: "update",
			type: "session_updated",
			metadata: { event_status: "completed" },
			content: [{ type: "data", data: { agent: { model: { id: model } } } }],
		};
		const live = { ...update, metadata: { ...update.metadata, sequence_number: null } };
		const pages = [0, 1].map((index) => ({ data: [update], streamOffset: streamFirst ? 1 : index }));
		expect(mergeChatPages(pages, [{ event: live }]).map(({ event }) => event)).toEqual([update]);
		if (streamFirst) f.event(live);
		await f.page([update]);
		if (!streamFirst) f.event(live);
		await f.page([update]);
		expect(f.controller.getSnapshot()).toMatchObject({
			connection: "connected",
			canSend: true,
			streamError: null,
			lastCursor: "epoch:1",
		});
		await f.ready;
		expect(f.list).toHaveBeenCalledTimes(2);
	});

	it.each([true, false])("完整正文按所在页与 SSE 实际到达顺序覆盖，SSE 在前 %s", async (streamFirst) => {
		await f.page([message("首次")]);
		if (streamFirst) f.event(message("实时消息"));
		await f.page([message("短")], "more");
		if (!streamFirst) f.event(message("实时消息"));
		// 结束分页的空正文和只含状态的更新不改变最近一份非空正文。
		f.event({ event_id: "answer", type: "message", metadata: { event_status: "completed" } }, "epoch:2");
		await f.page([{ ...message(""), content: [] }]);
		expect(f.controller.getSnapshot()).toMatchObject({
			connection: "connected",
			lastCursor: "epoch:2",
			messages: [{ id: "assistant:answer", parts: [{ text: streamFirst ? "短" : "实时消息" }] }],
		});
		await f.ready;
		expect(f.list).toHaveBeenCalledTimes(3);
	});

	it("初始历史与缓冲事件也按页到达顺序合并，补拉不必再包含该 ID", async () => {
		f.event(message("先收到的实时正文"));
		await f.page([message("历史")]);
		await f.page([]);
		expect(f.controller.getSnapshot()).toMatchObject({
			connection: "connected",
			messages: [{ parts: [{ text: "历史" }] }],
		});
	});

	it("前缀保护不受空序号或额外元数据影响，明确完成后允许缩短", async () => {
		const partial = message("你好世界", "in_progress");
		const live = {
			...message("你好", "in_progress"),
			metadata: { event_status: "in_progress", source: "stream", sequence_number: null },
		};
		await f.page([partial]);
		f.event(live);
		await f.page([partial]);
		expect(f.controller.connected).toBe(true);
		f.event(live, "epoch:2");
		expect(f.controller.getSnapshot()).toMatchObject({
			lastCursor: "epoch:2",
			messages: [{ parts: [{ text: "你好世界" }] }],
		});
		f.event(message("终稿"), "epoch:3");
		f.event(partial, "epoch:4");
		expect(f.controller.getSnapshot()).toMatchObject({
			lastCursor: "epoch:4",
			messages: [{ parts: [{ text: "终稿" }] }],
		});
	});

	it("跨页补拉的状态更新保留观察顺序，主会话 idle 后可继续发送", async () => {
		await f.page([]);
		const status: SessionEvent = { event_id: "status", type: "session_status", metadata: { status: "running" } };
		await f.page([status, { ...message("问"), role: "user" }], "more");
		f.event({ ...status, metadata: { status: "idle" } });
		await f.page([]);
		expect(f.controller.getSnapshot()).toMatchObject({
			phase: "idle",
			canSend: true,
			messages: [{ role: "user" }],
		});
	});

	it("仅 SSE 有生成中消息时，不拦截后续同一订阅的改写", async () => {
		await f.page([]);
		f.event(message("ABC", "in_progress"));
		await f.page([]);
		f.event(message("AB", "in_progress"), "epoch:2");
		expect(f.controller.getSnapshot().messages[0]?.parts).toMatchObject([{ text: "AB" }]);
	});

	it("同一条 SSE 在等待期间重复到达不能延后首次补查", async () => {
		const live = message("实时改写", "in_progress");
		const original = message("历史原文", "in_progress");
		f.event(live);
		await f.page([original]);
		await f.page([original]);
		await vi.advanceTimersByTimeAsync(14_000);
		f.event(live, "epoch:2");
		await vi.advanceTimersByTimeAsync(1_000);
		expect(f.list).toHaveBeenCalledTimes(3);
		await f.page([message("终稿")]);
		expect(f.controller.connected).toBe(true);
	});

	it("两份生成中正文尾段相同但前置块冲突，等到明确完成再覆盖", async () => {
		const partial = (prefix: string) => ({
			...message("", "in_progress"),
			content: [
				{ type: "text", text: prefix },
				{ type: "text", text: "尾" },
			],
		});
		await f.page([partial("原文")]);
		f.event(partial("原"));
		await f.page([partial("原文")]);
		expect(f.controller.connected).toBe(false);
		f.event(message("终稿"), "epoch:2");
		await f.ready;
		expect(f.controller.getSnapshot().messages[0]?.parts).toMatchObject([{ text: "终稿" }]);
	});

	describe.each(["message", "reasoning"])("%s 正文", (type) => {
		const partial = (value: string) => ({ ...message(value, "in_progress"), type });
		const complete = (value: string) => ({ ...message(value), type });

		it.each([true, false])("短分片和完成状态在首屏历史之前到达 %s，显式终稿仍可缩短", async (first) => {
			const history = [partial("完整的原文")];
			if (!first) await f.page(history);
			f.event(partial("完整"));
			f.event({ type, event_id: "answer", metadata: { event_status: "completed" } }, "epoch:2");
			if (first) await f.page(history);
			await f.page([]);
			await f.ready;
			expect(f.controller.getSnapshot().messages[0]?.parts).toMatchObject([{ text: "完整的原文" }]);
			expect(f.controller.store.getInProgressEvents?.()).toEqual([]);
			f.event(complete("完整"), "epoch:3");
			f.event(partial("旧分片"), "epoch:4");
			expect(f.controller.getSnapshot().messages[0]?.parts).toMatchObject([{ text: "完整" }]);
			expect(f.controller.store.getInProgressEvents?.()).toEqual([]);
			expect(f.list).toHaveBeenCalledTimes(2);
		});

		it("流内空文本不抹除已知正文，非空改写可以缩短", async () => {
			await f.page([]);
			await f.page([]);
			f.event(partial("今天好"));
			f.event(partial(""), "epoch:2");
			expect(f.controller.getSnapshot().messages[0]?.parts).toMatchObject([{ text: "今天好" }]);
			f.event(partial("今天"), "epoch:3");
			expect(f.controller.getSnapshot().messages[0]?.parts).toMatchObject([{ text: "今天" }]);
		});

		it("正文分叉时保留历史并等待明确终稿", async () => {
			await f.page([partial("原文")]);
			f.event(partial("另一份正文"));
			await f.page([]);
			expect(f.controller.connected).toBe(false);
			expect(f.controller.getSnapshot().messages[0]?.parts).toMatchObject([{ text: "原文" }]);
			f.event(complete("终稿"), "epoch:2");
			await f.ready;
			expect(f.controller.getSnapshot().messages[0]?.parts).toMatchObject([{ text: "终稿" }]);
			expect(f.list).toHaveBeenCalledTimes(2);
		});
	});

	it("主动同步只返回状态时保留已完成消息和线程", async () => {
		const threaded = { ...message("原文"), metadata: { thread_id: "sthr_a", event_status: "completed" } };
		await f.page([threaded]);
		await f.page([]);
		const refresh = f.controller.resync();
		await vi.advanceTimersByTimeAsync(0);
		await f.page([{ type: "message", event_id: "answer", metadata: { event_status: "completed" } }]);
		await refresh;
		expect(f.controller.getSnapshot()).toMatchObject({
			messages: [],
			threads: { sthr_a: [{ role: "assistant", parts: [{ text: "原文" }] }] },
		});
	});
});

it("空序号不覆盖有效序号，生成数据和原始对象相互独立", () => {
	const initial = { ...message("原文"), metadata: { sequence_number: 0, thread_id: "sthr_a" } };
	const last = { type: "message", event_id: "answer", metadata: { sequence_number: null } };
	const updates = mergeChatPages([{ data: [initial], streamOffset: 0 }], [{ event: last }]);
	expect(updates.map(({ event }) => event)).toEqual([initial]);
	expect(last.metadata.sequence_number).toBeNull();
});
