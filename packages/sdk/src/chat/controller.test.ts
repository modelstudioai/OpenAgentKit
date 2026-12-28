import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type EventsPage, KitError, type SessionEvent, type ToolApprovalsResponse } from "../protocol/index.ts";
import type { ChatProvider, StreamSessionOptions } from "../providers/contract.ts";
import { createChatController } from "./controller.ts";

function fixture(listEvents?: ChatProvider["listEvents"], readRemoteStatus?: ChatProvider["readRemoteStatus"]) {
	let streamOptions: StreamSessionOptions = {};
	let finish: () => void = () => undefined;
	let fail: (error: unknown) => void = () => undefined;
	const stream = vi.fn(async (_id: string, options: StreamSessionOptions = {}) => {
		streamOptions = options;
		await new Promise<void>((resolve, reject) => {
			finish = resolve;
			fail = reject;
			options.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
		});
	});
	let approvals: ToolApprovalsResponse = { requires_action: false, batch_id: null, pending_call_ids: [], requests: [] };
	const sendMessage = vi.fn(async () => ({ session_id: "s1", accepted: true, event_ids: [] as string[] }));
	const submitToolApproval = vi.fn(async () => ({ session_id: "s1", accepted: true, event_ids: ["approval-1"] }));
	const client = {
		stream,
		...(listEvents ? { listEvents } : {}),
		...(readRemoteStatus ? { readRemoteStatus } : {}),
		sendMessage,
		interrupt: vi.fn(async () => ({ interrupted: true })),
		toolApprovals: vi.fn(async () => approvals),
		submitToolApproval,
	} satisfies ChatProvider;
	const controller = createChatController(client, "s1", {
		backoff: { baseMs: 1, maxMs: 1, jitter: 0, maxAttempts: 2 },
	});
	return {
		client,
		controller,
		stream,
		sendMessage,
		submitToolApproval,
		ready: (cursor: string | null = "epoch:0") => streamOptions.onReady?.({ sessionId: "s1", replayed: 0, cursor }),
		event: (event: SessionEvent, cursor?: string) => streamOptions.onEvent?.(event, cursor),
		ping: () => streamOptions.onPing?.(Date.now()),
		reset: () => streamOptions.onReset?.(),
		end: () => {
			streamOptions.onDone?.({ status: "deleted", lastEventId: null });
			finish();
		},
		fail: (error: unknown) => fail(error),
		setApprovals: (value: ToolApprovalsResponse) => {
			approvals = value;
		},
	};
}

const historyMessage = (eventId: string, text: string, status = "completed"): SessionEvent => ({
	event_id: eventId,
	type: "message",
	role: "assistant",
	content: [{ type: "text", text }],
	metadata: { event_status: status },
});

function deferredPage() {
	let resolve!: (page: EventsPage) => void;
	const promise = new Promise<EventsPage>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

const emptyPage = { data: [], next_page_token: null };

describe("独立历史与实时订阅", () => {
	it("仅历史会话完整翻页而不订阅 SSE 或写入 Provider", async () => {
		const list = vi
			.fn<NonNullable<ChatProvider["listEvents"]>>()
			.mockResolvedValueOnce({ data: [{ ...historyMessage("a", "第一页"), role: "user" }], next_page_token: "next" })
			.mockResolvedValueOnce({ data: [historyMessage("b", "第二页")], next_page_token: null });
		const f = fixture(list);
		const history = createChatController(f.client, "history", { historyOnly: true });
		try {
			await history.connect();
			await history.connect();
			expect(list).toHaveBeenCalledTimes(2);
			expect(f.stream).not.toHaveBeenCalled();
			expect(history.getSnapshot().historyLoaded).toBe(true);
			expect(history.getSnapshot().messages).toHaveLength(2);
			expect(history.getSnapshot().canSend).toBe(false);
			await expect(history.send("只读")).rejects.toMatchObject({ code: "forbidden" });
			await expect(history.stop()).rejects.toMatchObject({ code: "forbidden" });
			expect(f.client.sendMessage).not.toHaveBeenCalled();
			expect(f.client.interrupt).not.toHaveBeenCalled();
		} finally {
			history.dispose();
			f.controller.dispose();
		}
	});

	it("并行启动，历史先展示，ready 后分页补齐未完成事件并与缓冲快照去重", async () => {
		const createdAt = "2026-10-30T03:00:01Z";
		const partial = { ...historyMessage("b", "部分", "in_progress"), created_at: createdAt };
		const lastPage = deferredPage();
		const list = vi
			.fn<NonNullable<ChatProvider["listEvents"]>>()
			.mockResolvedValueOnce({ data: [historyMessage("a", "历史"), partial], next_page_token: null })
			.mockResolvedValueOnce({ data: [historyMessage("b", "完整")], next_page_token: "next" })
			.mockReturnValueOnce(lastPage.promise);
		const f = fixture(list);
		const connected = f.controller.connect();
		expect(list).toHaveBeenCalledOnce();
		expect(f.stream).toHaveBeenCalledOnce();
		await tick();
		expect(f.controller.getSnapshot()).toMatchObject({
			historyLoaded: true,
			connection: "connecting",
			canSend: false,
			lastCursor: null,
			messages: [{ parts: [{ text: "历史部分" }] }],
		});
		expect(list).toHaveBeenCalledOnce();
		f.ready();
		await tick();
		expect(list.mock.calls[1]?.[1]).toMatchObject({ afterId: "a", createdAtGte: createdAt });
		expect(list.mock.calls[2]?.[1]).toMatchObject({ pageToken: "next", createdAtGte: createdAt });
		expect(list.mock.calls[2]?.[1]?.afterId).toBeUndefined();
		f.event(partial, "epoch:1");
		f.event(historyMessage("c", "补拉"), "epoch:2");
		f.event(historyMessage("d", "实时"), "epoch:3");
		expect(f.controller.getSnapshot()).toMatchObject({
			canSend: false,
			lastCursor: null,
			messages: [{ parts: [{ text: "历史部分" }] }],
		});
		lastPage.resolve({ data: [historyMessage("c", "补拉")], next_page_token: null });
		await connected;
		expect(f.controller.getSnapshot()).toMatchObject({
			canSend: true,
			lastCursor: "epoch:3",
			messages: [{ parts: [{ text: "历史完整补拉实时" }] }],
		});
		f.controller.dispose();
	});

	it("ready 早于初始分页时等待完整历史，后端忽略增量条件返回全量也不会重复或回退", async () => {
		const secondPage = deferredPage();
		const first = historyMessage("a", "旧消息");
		const list = vi
			.fn<NonNullable<ChatProvider["listEvents"]>>()
			.mockResolvedValueOnce({
				data: [first, historyMessage("b", "部分", "in_progress")],
				next_page_token: "opaque-next",
			})
			.mockReturnValueOnce(secondPage.promise)
			.mockResolvedValueOnce({
				data: [first, historyMessage("b", "部分", "in_progress"), historyMessage("c", "新消息")],
				next_page_token: null,
			});
		const f = fixture(list);
		const connected = f.controller.connect();
		f.ready();
		await tick();
		expect(list).toHaveBeenCalledTimes(2);
		expect(list.mock.calls[1]?.[1]).toMatchObject({ pageToken: "opaque-next", limit: 100 });
		expect(f.controller.getSnapshot()).toMatchObject({ historyLoaded: false, messages: [], canSend: false });
		f.event(historyMessage("c", "新消息"), "epoch:1");
		secondPage.resolve({ data: [historyMessage("b", "完整")], next_page_token: null });
		await connected;
		// 无可靠时间时重新查询全量，即使有 event_id 也不依赖上游的 after_id。
		expect(list.mock.calls[2]?.[1]?.afterId).toBeUndefined();
		expect(f.controller.getSnapshot()).toMatchObject({
			lastCursor: "epoch:1",
			messages: [{ parts: [{ text: "旧消息完整新消息" }] }],
		});
		f.controller.dispose();
	});

	it("空历史先结束加载，补拉完成前不会发送", async () => {
		const gap = deferredPage();
		const list = vi
			.fn<NonNullable<ChatProvider["listEvents"]>>()
			.mockResolvedValueOnce(emptyPage)
			.mockReturnValueOnce(gap.promise);
		const f = fixture(list);
		const sending = f.controller.send("hi");
		await tick();
		expect(f.controller.getSnapshot()).toMatchObject({ historyLoaded: true, messages: [], canSend: false });
		expect(f.sendMessage).not.toHaveBeenCalled();
		f.ready();
		await tick();
		expect(list).toHaveBeenCalledTimes(2);
		expect(list.mock.calls[1]?.[1]?.afterId).toBeUndefined();
		expect(f.sendMessage).not.toHaveBeenCalled();
		gap.resolve({ data: [historyMessage("a", "建连期间")], next_page_token: null });
		await sending;
		expect(f.sendMessage).toHaveBeenCalledOnce();
		expect(f.controller.getSnapshot().messages[0]?.parts).toMatchObject([{ text: "建连期间" }]);
		f.controller.dispose();
	});

	it("订阅先失败也允许在途历史完成，保留已读消息且禁止发送", async () => {
		const page = deferredPage();
		const f = fixture(() => page.promise);
		const rejected = expect(f.controller.connect()).rejects.toThrow("订阅失败");
		f.fail(new KitError("provider_error", "订阅失败"));
		await tick();
		page.resolve({ data: [historyMessage("a", "仍可查看")], next_page_token: null });
		await rejected;
		await tick();
		expect(f.controller.getSnapshot()).toMatchObject({
			historyLoaded: true,
			connection: "disconnected",
			canSend: false,
			messages: [{ parts: [{ text: "仍可查看" }] }],
		});
		f.controller.dispose();
	});

	it("有效游标续传，reset 后重新分页，期间保留原有消息", async () => {
		const nextHistory = deferredPage();
		const list = vi
			.fn<NonNullable<ChatProvider["listEvents"]>>()
			.mockResolvedValueOnce({ data: [historyMessage("a", "历史")], next_page_token: null })
			.mockResolvedValueOnce(emptyPage)
			.mockReturnValueOnce(nextHistory.promise);
		const f = fixture(list);
		const connected = f.controller.connect();
		f.ready("epoch:0");
		await connected;
		f.event(historyMessage("b", "实时"), "epoch:1");
		const error = new KitError("provider_error", "断流", { retryable: true });
		f.fail(error);
		await vi.waitFor(() => expect(f.stream).toHaveBeenCalledTimes(2));
		expect(f.stream).toHaveBeenLastCalledWith("s1", expect.objectContaining({ after: "epoch:1" }));
		f.ready("epoch:1");
		expect(list).toHaveBeenCalledTimes(2);
		f.fail(error);
		await vi.waitFor(() => expect(f.stream).toHaveBeenCalledTimes(3));
		f.reset();
		f.ready("next:0");
		expect(f.controller.getSnapshot()).toMatchObject({
			canSend: false,
			messages: [{ parts: [{ text: "历史实时" }] }],
		});
		nextHistory.resolve({ data: [historyMessage("c", "补齐后的历史")], next_page_token: null });
		await f.controller.connect();
		expect(list).toHaveBeenCalledTimes(3);
		expect(list.mock.calls[2]?.[1]?.afterId).toBeUndefined();
		expect(f.controller.getSnapshot()).toMatchObject({
			lastCursor: "next:0",
			messages: [{ parts: [{ text: "补齐后的历史" }] }],
		});
		expect(f.sendMessage).not.toHaveBeenCalled();
		f.controller.dispose();
	});

	it.each(["初始", "补拉"])("关闭会话同时取消%s分页与实时，迟到页不提交", async (phase) => {
		const page = deferredPage();
		const list = vi.fn<NonNullable<ChatProvider["listEvents"]>>().mockReturnValue(page.promise);
		if (phase === "补拉") list.mockResolvedValueOnce(emptyPage);
		const f = fixture(list);
		const rejected = expect(f.controller.connect()).rejects.toBeDefined();
		if (phase === "补拉") f.ready();
		await tick();
		const signal = list.mock.calls[phase === "补拉" ? 1 : 0]?.[1]?.signal;
		expect(signal?.aborted).toBe(false);
		f.controller.dispose();
		await rejected;
		expect(signal?.aborted).toBe(true);
		expect(f.stream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
		page.resolve({ data: [historyMessage("late", "迟到")], next_page_token: null });
		await tick();
		expect(f.controller.getSnapshot().messages).toEqual([]);
	});

	it("历史分页失败不会发布半份历史，退避时重新订阅并分页", async () => {
		const list = vi
			.fn<NonNullable<ChatProvider["listEvents"]>>()
			.mockResolvedValueOnce({ data: [historyMessage("incomplete", "半份历史")], next_page_token: "next" })
			.mockRejectedValueOnce(new KitError("provider_error", "下一页暂不可用", { retryable: true }))
			.mockResolvedValueOnce({ data: [historyMessage("complete", "完整历史")], next_page_token: null })
			.mockResolvedValueOnce(emptyPage);
		const f = fixture(list);
		const views: string[] = [];
		const unsubscribe = f.controller.subscribe(() => {
			const part = f.controller.getSnapshot().messages[0]?.parts[0];
			if (part?.type === "text") views.push(part.text);
		});
		const connected = f.controller.connect();
		f.ready("first:0");
		await vi.waitFor(() => expect(f.stream).toHaveBeenCalledTimes(2));
		expect(f.stream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
		expect(f.controller.getSnapshot()).toMatchObject({ canSend: false, lastCursor: null });
		f.ready("next:0");
		await connected;
		expect(views).not.toContain("半份历史");
		expect(f.controller.getSnapshot()).toMatchObject({
			lastCursor: "next:0",
			messages: [{ parts: [{ text: "完整历史" }] }],
		});
		unsubscribe();
		f.controller.dispose();
	});

	it.each(["初始", "补拉"])("%s分页从请求发出独立计时，超时取消本次读取和订阅", async (phase) => {
		vi.useFakeTimers();
		const list = vi.fn<NonNullable<ChatProvider["listEvents"]>>(() => new Promise(() => {}));
		if (phase === "补拉") list.mockResolvedValueOnce({ data: [historyMessage("a", "历史")], next_page_token: null });
		const f = fixture(list);
		const connected = f.controller.connect().catch(() => undefined);
		try {
			if (phase === "补拉") {
				await vi.advanceTimersByTimeAsync(20_000);
				f.ready();
				await vi.advanceTimersByTimeAsync(0);
			}
			const signal = list.mock.calls[phase === "补拉" ? 1 : 0]?.[1]?.signal;
			await vi.advanceTimersByTimeAsync(29_999);
			expect(signal?.aborted).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			expect(signal?.aborted).toBe(true);
			expect(f.stream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
			expect(f.controller.getSnapshot().streamError?.message).toContain("超时");
			if (phase === "补拉") expect(f.controller.getSnapshot().messages[0]?.parts).toMatchObject([{ text: "历史" }]);
		} finally {
			f.controller.dispose();
			await connected;
			vi.useRealTimers();
		}
	});
});

describe("历史补拉与异常核对", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("三页 205 条历史先展示，ready 延迟三秒，含边界补拉一页后保留 206 个唯一锚点", async () => {
		const events = Array.from(
			{ length: 206 },
			(_, i): SessionEvent => ({
				...historyMessage(`u${i}`, `问题 ${i}`),
				role: "user",
				created_at: new Date(Date.UTC(2026, 11, 15, 0, 0, i)).toISOString(),
			}),
		);
		const list = vi
			.fn<NonNullable<ChatProvider["listEvents"]>>()
			.mockResolvedValueOnce({ data: events.slice(0, 100), next_page_token: "second" })
			.mockResolvedValueOnce({ data: events.slice(100, 200), next_page_token: "third" })
			.mockResolvedValueOnce({ data: events.slice(200, 205), next_page_token: null })
			.mockResolvedValueOnce({ data: events.slice(204), next_page_token: null });
		const f = fixture(list);
		try {
			const connected = f.controller.connect();
			await vi.advanceTimersByTimeAsync(0);
			expect(f.controller.getSnapshot().messages).toHaveLength(205);
			expect(f.controller.getSnapshot()).toMatchObject({ historyLoaded: true, canSend: false });
			await vi.advanceTimersByTimeAsync(3_000);
			expect(list).toHaveBeenCalledTimes(3);
			f.ready();
			f.event(events[205]!, "epoch:1");
			await connected;
			expect(list.mock.calls.map(([, query]) => [query?.limit, query?.pageToken, query?.createdAtGte])).toEqual([
				[100, undefined, undefined],
				[100, "second", undefined],
				[100, "third", undefined],
				[100, undefined, events[204]?.created_at],
			]);
			expect(f.controller.getSnapshot().messages.map((m) => m.id)).toEqual(events.map((e) => e.event_id));
		} finally {
			f.controller.dispose();
		}
	});

	it.each(["首次补拉", "主动同步"])("%s 收到旧 HTTP 前缀时立即保留较长正文，完成帧仍可缩短", async (mode) => {
		const first = historyMessage("a", "ABCDE", "in_progress");
		const list = vi
			.fn<NonNullable<ChatProvider["listEvents"]>>()
			.mockResolvedValueOnce({ data: [first], next_page_token: null });
		if (mode === "主动同步") list.mockResolvedValueOnce({ data: [first], next_page_token: null });
		list.mockResolvedValueOnce({ data: [historyMessage("a", "AB", "in_progress")], next_page_token: null });
		const f = fixture(list);
		try {
			let ready = f.controller.connect();
			f.ready();
			if (mode === "主动同步") {
				await ready;
				ready = f.controller.resync();
			}
			await vi.advanceTimersByTimeAsync(0);
			expect(f.controller.connected).toBe(true);
			await ready;
			expect(f.controller.getSnapshot().messages[0]?.parts).toMatchObject([{ text: "ABCDE" }]);
			f.event(historyMessage("a", "终稿"), "epoch:1");
			expect(f.controller.getSnapshot().messages[0]?.parts).toMatchObject([{ text: "终稿" }]);
			expect(list).toHaveBeenCalledTimes(mode === "主动同步" ? 3 : 2);
			expect(f.stream).toHaveBeenCalledOnce();
		} finally {
			f.controller.dispose();
		}
	});

	it.each([
		["AB", "ABC"],
		["ABC", "AB"],
	])("补拉 %s 与 SSE %s 按原位合并并推进游标，生成中允许停止", async (http, live) => {
		const list = vi
			.fn<NonNullable<ChatProvider["listEvents"]>>()
			.mockResolvedValueOnce({ data: [historyMessage("a", "A", "in_progress")], next_page_token: null })
			.mockResolvedValueOnce({
				data: [historyMessage("a", http, "in_progress"), historyMessage("b", "尾")],
				next_page_token: null,
			});
		const f = fixture(list);
		try {
			const connected = f.controller.connect();
			f.ready();
			f.event(historyMessage("a", live, "in_progress"), "epoch:1");
			await vi.advanceTimersByTimeAsync(0);
			expect(f.controller.getSnapshot()).toMatchObject({
				connection: "connected",
				turnRunning: true,
				canSend: false,
				lastCursor: "epoch:1",
				messages: [{ id: "assistant:a", parts: [{ text: "ABC尾" }] }],
			});
			await connected;
			expect(list).toHaveBeenCalledTimes(2);
			await f.controller.stop();
			expect(f.client.interrupt).toHaveBeenCalledOnce();
			expect(f.controller.getSnapshot().phase).toBe("stopping");
			f.event({ event_id: "end", type: "session_status", metadata: { status: "idle" } }, "epoch:2");
			expect(f.controller.getSnapshot()).toMatchObject({ turnRunning: false, canSend: true });
		} finally {
			f.controller.dispose();
		}
	});

	it("只有两次 HTTP 快照时直接采纳较长正文，实时追平前只推进游标", async () => {
		const list = vi
			.fn<NonNullable<ChatProvider["listEvents"]>>()
			.mockResolvedValueOnce({ data: [historyMessage("a", "你好", "in_progress")], next_page_token: null })
			.mockResolvedValueOnce({ data: [historyMessage("a", "你好世界", "in_progress")], next_page_token: null });
		const f = fixture(list);
		try {
			const connected = f.controller.connect();
			f.ready();
			await vi.advanceTimersByTimeAsync(0);
			expect(f.controller.connected).toBe(true);
			await connected;
			expect(list).toHaveBeenCalledTimes(2);
			f.event(historyMessage("a", "你好世", "in_progress"), "epoch:1");
			expect(f.controller.getSnapshot()).toMatchObject({
				lastCursor: "epoch:1",
				messages: [{ parts: [{ text: "你好世界" }] }],
			});
			f.event(historyMessage("a", "你好世界", "in_progress"), "epoch:2");
			f.event(historyMessage("a", "你好", "in_progress"), "epoch:3");
			expect(f.controller.getSnapshot().messages[0]?.parts).toMatchObject([{ text: "你好" }]);
		} finally {
			f.controller.dispose();
		}
	});

	it("SSE 先报网络错误、首轮历史随后拒绝访问时不再重连", async () => {
		const f = fixture(async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
			throw new KitError("forbidden", "权限变更");
		});
		try {
			const rejected = expect(f.controller.connect()).rejects.toMatchObject({ code: "forbidden" });
			f.fail(new KitError("provider_error", "网络错误", { retryable: true }));
			await vi.advanceTimersByTimeAsync(100);
			await rejected;
			expect(f.stream).toHaveBeenCalledOnce();
			expect(f.controller.getSnapshot()).toMatchObject({ messages: [], streamError: { code: "forbidden" } });
		} finally {
			f.controller.dispose();
		}
	});

	function openConflict() {
		const partial = { ...historyMessage("answer", "原文", "in_progress"), created_at: "2026-12-15T00:00:00Z" };
		const list = vi.fn<NonNullable<ChatProvider["listEvents"]>>().mockResolvedValue({
			data: [partial],
			next_page_token: null,
		});
		const status = vi.fn(async () => "running");
		const f = fixture(list, status);
		const connected = f.controller.connect();
		f.ready();
		// 生成中的内容块结构不同，无法按同一段累计文本安全合并。
		const live = historyMessage("answer", "原文扩写", "in_progress");
		f.event({ ...live, content: [{ type: "text", text: "新增段落" }, ...live.content!] }, "epoch:1");
		return { f, list, status, connected };
	}

	it.each(["退避", "补查"])("冲突中保留原文与订阅并禁止停止，实时 completed 提前结束%s", async (phase) => {
		const { f, list, status, connected } = openConflict();
		try {
			await vi.advanceTimersByTimeAsync(499);
			const late = deferredPage();
			if (phase === "补查") {
				list.mockReturnValueOnce(late.promise);
				await vi.advanceTimersByTimeAsync(1);
				expect(list.mock.calls[2]?.[1]?.signal?.aborted).toBe(false);
			}
			expect(f.controller.getSnapshot()).toMatchObject({
				messages: [{ parts: [{ text: "原文" }] }],
				canSend: false,
				turnRunning: true,
			});
			await expect(f.controller.stop()).rejects.toMatchObject({ code: "conflict" });
			expect(f.client.interrupt).not.toHaveBeenCalled();
			expect(status).toHaveBeenCalledOnce();
			expect(f.stream.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
			f.event(historyMessage("answer", "完整"), "epoch:2");
			await connected;
			if (phase === "补查") {
				expect(list.mock.calls[2]?.[1]?.signal?.aborted).toBe(true);
				late.resolve({ data: [historyMessage("answer", "迟到旧正文", "in_progress")], next_page_token: null });
			}
			await vi.advanceTimersByTimeAsync(4_000);
			expect(f.controller.getSnapshot()).toMatchObject({
				connection: "connected",
				lastCursor: "epoch:2",
				messages: [{ parts: [{ text: "完整" }] }],
			});
			expect(list).toHaveBeenCalledTimes(phase === "补查" ? 3 : 2);
			expect(f.stream).toHaveBeenCalledOnce();
		} finally {
			f.controller.dispose();
		}
	});

	it("冲突分别退避 500、1000、2000 毫秒，耗尽后可在原订阅手动全量同步", async () => {
		const { f, list, connected } = openConflict();
		const rejected = expect(connected).rejects.toMatchObject({ code: "provider_error" });
		try {
			for (const [index, delay] of [500, 1000, 2000].entries()) {
				await vi.advanceTimersByTimeAsync(delay - 1);
				expect(list).toHaveBeenCalledTimes(index + 2);
				await vi.advanceTimersByTimeAsync(1);
				expect(list).toHaveBeenCalledTimes(index + 3);
			}
			await rejected;
			expect(f.controller.getSnapshot()).toMatchObject({
				canSend: false,
				streamError: { code: "provider_error" },
				messages: [{ parts: [{ text: "原文" }] }],
			});
			await vi.advanceTimersByTimeAsync(15_000);
			expect(list).toHaveBeenCalledTimes(5);
			expect(f.stream.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
			list.mockResolvedValueOnce({ data: [historyMessage("answer", "核对完成")], next_page_token: null });
			await f.controller.resync();
			expect(list).toHaveBeenCalledTimes(6);
			expect(list.mock.calls[5]?.[1]?.createdAtGte).toBeUndefined();
			expect(f.controller.getSnapshot()).toMatchObject({
				connection: "connected",
				streamError: null,
				canSend: true,
				messages: [{ parts: [{ text: "核对完成" }] }],
			});
			expect(f.stream).toHaveBeenCalledOnce();
			expect(f.sendMessage).not.toHaveBeenCalled();
			expect(f.client.interrupt).not.toHaveBeenCalled();
			expect(f.submitToolApproval).not.toHaveBeenCalled();
		} finally {
			f.controller.dispose();
		}
	});

	it.each([401, 403, 404])("订阅返回 %i 立即取消在途历史，忽略迟到页且不重试", async (status) => {
		const page = deferredPage();
		const list = vi.fn<NonNullable<ChatProvider["listEvents"]>>().mockReturnValue(page.promise);
		const f = fixture(list);
		try {
			const rejected = expect(f.controller.connect()).rejects.toMatchObject({ status });
			f.fail(new KitError("provider_error", "无法访问", { status, retryable: true }));
			await vi.advanceTimersByTimeAsync(0);
			expect(list.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
			expect(f.stream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
			await rejected;
			page.resolve({ data: [historyMessage("late", "未授权历史")], next_page_token: null });
			await vi.advanceTimersByTimeAsync(30_000);
			expect(f.controller.getSnapshot()).toMatchObject({ messages: [], historyLoaded: false, canSend: false });
			expect(f.stream).toHaveBeenCalledOnce();
			expect(list).toHaveBeenCalledOnce();
		} finally {
			f.controller.dispose();
		}
	});

	it("业务事件持续时不轮询，静默 15 秒即使有心跳也核对，idle 触发本连接全量重建", async () => {
		const list = vi.fn<NonNullable<ChatProvider["listEvents"]>>().mockResolvedValue(emptyPage);
		const status = vi.fn(async () => "idle");
		const f = fixture(list, status);
		try {
			const connected = f.controller.connect();
			f.ready();
			await connected;
			for (let i = 1; i <= 3; i++) {
				f.event(historyMessage("a", `生成中 ${i}`, "in_progress"), `epoch:${i}`);
				await vi.advanceTimersByTimeAsync(10_000);
			}
			f.ping();
			await vi.advanceTimersByTimeAsync(4_999);
			expect(status).not.toHaveBeenCalled();
			expect(list).toHaveBeenCalledTimes(2);
			const full = deferredPage();
			list.mockReturnValueOnce(full.promise);
			await vi.advanceTimersByTimeAsync(1);
			expect(status).toHaveBeenCalledOnce();
			expect(list).toHaveBeenCalledTimes(3);
			expect(list.mock.calls[2]?.[1]?.createdAtGte).toBeUndefined();
			expect(list.mock.calls[2]?.[1]?.afterId).toBeUndefined();
			expect(f.controller.getSnapshot()).toMatchObject({
				canSend: false,
				turnRunning: true,
				messages: [{ parts: [{ text: "生成中 3" }] }],
			});
			full.resolve({
				data: [
					historyMessage("a", "最终回复"),
					{ event_id: "end", type: "session_status", metadata: { status: "idle" } },
				],
				next_page_token: null,
			});
			await vi.advanceTimersByTimeAsync(30_000);
			expect(f.controller.getSnapshot()).toMatchObject({
				lastCursor: "epoch:3",
				canSend: true,
				turnRunning: false,
				messages: [{ parts: [{ text: "最终回复" }] }],
			});
			expect(status).toHaveBeenCalledOnce();
			expect(f.stream).toHaveBeenCalledOnce();
		} finally {
			f.controller.dispose();
		}
	});

	it("状态未知不结束回合，持续静默每 15 秒最多核对一次，业务恢复后忽略迟到的 idle", async () => {
		const list = vi.fn<NonNullable<ChatProvider["listEvents"]>>().mockResolvedValue(emptyPage);
		let resolve!: (status: string) => void;
		const status = vi
			.fn<NonNullable<ChatProvider["readRemoteStatus"]>>()
			.mockResolvedValueOnce(undefined)
			.mockImplementationOnce(() => new Promise((done) => (resolve = done)));
		const f = fixture(list, status);
		try {
			const connected = f.controller.connect();
			f.ready();
			await connected;
			f.event(historyMessage("a", "短", "in_progress"));
			await vi.advanceTimersByTimeAsync(29_999);
			expect(status).toHaveBeenCalledOnce();
			expect(f.controller.getSnapshot().turnRunning).toBe(true);
			await vi.advanceTimersByTimeAsync(1);
			expect(status).toHaveBeenCalledTimes(2);
			f.event(historyMessage("a", "新进展", "in_progress"));
			resolve("idle");
			await vi.advanceTimersByTimeAsync(0);
			expect(list).toHaveBeenCalledTimes(2);
			expect(f.controller.getSnapshot()).toMatchObject({
				turnRunning: true,
				messages: [{ parts: [{ text: "新进展" }] }],
			});
		} finally {
			f.controller.dispose();
		}
		await vi.advanceTimersByTimeAsync(30_000);
		expect(status).toHaveBeenCalledTimes(2);
	});

	it("等待工具审批时不以 idle 误判完成", async () => {
		const list = vi.fn<NonNullable<ChatProvider["listEvents"]>>().mockResolvedValue(emptyPage);
		const status = vi.fn(async () => "idle");
		const f = fixture(list, status);
		try {
			const connected = f.controller.connect();
			f.ready();
			await connected;
			f.event(historyMessage("a", "等待审批", "in_progress"));
			f.event({
				event_id: "pause",
				type: "session_status",
				metadata: { status: "idle", stop_reason: { type: "requires_action" } },
			});
			await vi.advanceTimersByTimeAsync(30_000);
			expect(f.controller.getSnapshot()).toMatchObject({ phase: "requires_action", turnRunning: true, canSend: false });
			expect(status).not.toHaveBeenCalled();
			expect(list).toHaveBeenCalledTimes(2);
			expect(f.submitToolApproval).not.toHaveBeenCalled();
		} finally {
			f.controller.dispose();
		}
	});
});

const pending: ToolApprovalsResponse = {
	requires_action: true,
	batch_id: "b1",
	pending_call_ids: ["c1"],
	requests: [
		{
			batch_id: "b1",
			call_id: "c1",
			request_event_id: "r1",
			name: "search",
			arguments: "{}",
			tool_type: "builtin",
			actionable: true,
			status: "pending",
		},
	],
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("chat controller", () => {
	it("等待 ready 再发送，connect 在持久订阅结束前返回", async () => {
		const f = fixture();
		const sending = f.controller.send("hi", { clientMessageId: "cm1" });
		expect(f.sendMessage).not.toHaveBeenCalled();
		f.ready();
		await sending;
		expect(f.sendMessage).toHaveBeenCalledOnce();
		expect(f.controller.connected).toBe(true);
		f.event(
			{
				event_id: "u1",
				type: "message",
				role: "user",
				content: [{ type: "text", text: "hi" }],
				metadata: { client_message_id: "cm1" },
			},
			"epoch:1",
		);
		f.event(
			{ event_id: "a1", type: "message", role: "assistant", content: [{ type: "text", text: "hello" }] },
			"epoch:2",
		);
		f.event({ event_id: "s1", type: "session_status", metadata: { status: "idle" } }, "epoch:3");
		expect(f.controller.getSnapshot().messages.map((m) => m.role)).toEqual(["user", "assistant"]);
		expect(f.controller.getSnapshot().turnRunning).toBe(false);
		expect(f.controller.connected).toBe(true);
		f.controller.dispose();
	});
	it("发送失败保留 failed 乐观消息，不自动重发", async () => {
		const f = fixture();
		f.sendMessage.mockRejectedValueOnce(new Error("POST uncertain"));
		const sending = f.controller.send("draft");
		f.ready();
		await expect(sending).rejects.toThrow("POST uncertain");
		expect(f.controller.getSnapshot().messages[0]).toMatchObject({
			status: "failed",
			parts: [{ type: "text", text: "draft" }],
		});
		expect(f.sendMessage).toHaveBeenCalledOnce();
		f.controller.dispose();
	});
	it("skills 授权名单随正文上送，乐观气泡按协议 token 投影（ADR-0016）", async () => {
		const f = fixture();
		const sending = f.controller.send("用 /animate 做转场", { skills: ["animate"] });
		f.ready();
		await sending;
		expect(f.sendMessage).toHaveBeenCalledWith(
			"s1",
			expect.objectContaining({ text: "用 /animate 做转场", skills: ["animate"] }),
		);
		expect(f.controller.getSnapshot().messages[0]).toMatchObject({
			parts: [{ type: "text", text: "用 [使用 Skill:animate] 做转场" }],
		});
		f.event({ event_id: "idle-1", type: "session_status", metadata: { status: "idle" } }, "epoch:1");
		await f.controller.send("未授权 /animate 原样");
		expect(f.sendMessage).toHaveBeenLastCalledWith("s1", expect.not.objectContaining({ skills: expect.anything() }));
		expect(f.controller.getSnapshot().messages.at(-1)).toMatchObject({
			parts: [{ type: "text", text: "未授权 /animate 原样" }],
		});
		f.controller.dispose();
	});
	it("断线重连使用传输 cursor，同 event_id 的快照继续替换", async () => {
		const f = fixture();
		const connected = f.controller.connect();
		f.ready();
		await connected;
		f.event({ event_id: "a", type: "message", content: [{ type: "text", text: "你" }] }, "epoch:7");
		f.fail(new KitError("provider_error", "network", { retryable: true }));
		await vi.waitFor(() => expect(f.stream).toHaveBeenCalledTimes(2));
		expect(f.stream.mock.calls[1]?.[1]?.after).toBe("epoch:7");
		f.ready("epoch:7");
		f.event({ event_id: "a", type: "message", content: [{ type: "text", text: "你好" }] }, "epoch:8");
		expect(f.controller.getSnapshot().messages[0]?.parts).toMatchObject([{ type: "text", text: "你好" }]);
		f.controller.dispose();
	});
	// 保护未确认发送：重建不能将旧 idle 变成完成证据；真实回显及新完成状态仍可解锁下一轮。
	it.each(["same", "new", "none"] as const)("reset 保留在途发送，游标 epoch=%s", async (epoch) => {
		const f = fixture();
		const initialCursor = epoch === "none" ? undefined : "old:1";
		const replayCursor = epoch === "none" ? undefined : epoch === "same" ? "old:1" : "new:1";
		const idle: SessionEvent = {
			event_id: "idle-before-send",
			type: "session_status",
			metadata: { event_status: "completed", status: "idle" },
		};
		// HTTP 历史和 SSE 对同一对象可能使用不同字段顺序，它不是新版本或本轮完成证据。
		const replayedIdle: SessionEvent = {
			metadata: { status: "idle", event_status: "completed" },
			type: "session_status",
			event_id: "idle-before-send",
		};
		let accept!: () => void;
		f.sendMessage.mockImplementationOnce(async () => {
			await new Promise<void>((resolve) => (accept = resolve));
			return { session_id: "s1", accepted: true, event_ids: ["user-echo"] };
		});
		try {
			const connected = f.controller.connect();
			f.event(idle, initialCursor);
			f.ready(initialCursor ?? null);
			await connected;
			const sending = f.controller.send("first");
			await vi.waitFor(() => expect(f.sendMessage).toHaveBeenCalledOnce());
			f.fail(new KitError("provider_error", "connection lost", { retryable: true }));
			await vi.waitFor(() => expect(f.stream).toHaveBeenCalledTimes(2));
			expect(f.stream.mock.calls[1]?.[1]?.after).toBe(initialCursor ?? null);
			f.reset();
			f.event(replayedIdle, replayCursor);
			f.ready(replayCursor ?? null);
			expect(f.controller.getSnapshot()).toMatchObject({ phase: "running", canSend: false });
			await expect(f.controller.send("second")).rejects.toThrow();
			expect(f.sendMessage).toHaveBeenCalledOnce();
			accept();
			await sending;
			// POST 确认后、Provider 回显前再次重建也不能把旧 idle 当作本轮完成。
			f.reset();
			f.event(replayedIdle, replayCursor);
			f.ready(replayCursor ?? null);
			expect(f.controller.getSnapshot().canSend).toBe(false);
			f.reset();
			f.event(idle, replayCursor);
			f.event({ event_id: "user-echo", type: "message", role: "user", content: [{ type: "text", text: "first" }] });
			f.event({ ...idle, event_id: "idle-after-send" });
			f.ready(null);
			expect(f.controller.getSnapshot()).toMatchObject({
				phase: "idle",
				canSend: true,
				messages: [{ id: "user-echo", status: "done" }],
			});
			await f.controller.send("second");
			expect(f.sendMessage).toHaveBeenCalledTimes(2);
		} finally {
			accept?.();
			f.controller.dispose();
		}
	});
	it("done 和 interrupt 响应不能代替 Provider 完成状态", async () => {
		const f = fixture();
		const send = f.controller.send("hi");
		f.ready();
		await send;
		await f.controller.stop();
		expect(f.controller.getSnapshot().phase).toBe("stopping");
		f.end();
		await tick();
		expect(f.controller.getSnapshot().turnRunning).toBe(true);
		f.controller.dispose();
	});
	it("dispose 拒绝首帧等待且旧异步回写被丢弃", async () => {
		const f = fixture();
		const send = f.controller.send("hi");
		f.controller.dispose();
		await expect(send).rejects.toThrow("关闭");
		f.ready();
		f.event({ event_id: "late", type: "message", content: [{ type: "text", text: "late" }] }, "epoch:1");
		expect(f.sendMessage).not.toHaveBeenCalled();
		expect(f.controller.getSnapshot().messages).toEqual([]);
	});
	it.each(["allow", "deny"] as const)("人工 %s 一次审批，提交成功仍等待 Provider", async (result) => {
		const f = fixture();
		f.setApprovals(pending);
		const submission = f.controller.submitApproval({ batch_id: "b1", call_id: "c1", result });
		f.ready();
		await submission;
		expect(f.submitToolApproval).toHaveBeenCalledWith("s1", { batch_id: "b1", call_id: "c1", result });
		expect(f.controller.getSnapshot().approvals[0]?.status).toBe("submitted");
		expect(f.controller.getSnapshot().phase).toBe("requires_action");
		await expect(f.controller.send("new turn")).rejects.toThrow("等待工具审批");
		f.controller.dispose();
	});
	it("过期批次和未知审批不能发送", async () => {
		const f = fixture();
		f.setApprovals(pending);
		const submission = f.controller.submitApproval({ batch_id: "old", call_id: "c1", result: "allow" });
		f.ready();
		await expect(submission).rejects.toThrow("过期");
		expect(f.submitToolApproval).not.toHaveBeenCalled();
		f.controller.dispose();
	});
	it("审批网络结果不明先查询，不自动重发；仍 pending 需再次人工确认", async () => {
		const f = fixture();
		f.setApprovals(pending);
		f.submitToolApproval.mockRejectedValueOnce(new Error("lost response"));
		const submission = f.controller.submitApproval({ batch_id: "b1", call_id: "c1", result: "deny" });
		f.ready();
		await expect(submission).rejects.toThrow("lost response");
		expect(f.client.toolApprovals).toHaveBeenCalledTimes(2);
		expect(f.submitToolApproval).toHaveBeenCalledOnce();
		expect(f.controller.getSnapshot().approvals[0]?.status).toBe("pending");
		f.controller.dispose();
	});
	it("409 审批冲突刷新当前集合，不能保留旧可操作按钮", async () => {
		const f = fixture();
		f.setApprovals(pending);
		f.submitToolApproval.mockImplementationOnce(async () => {
			f.setApprovals({ ...pending, pending_call_ids: [], requests: [] });
			throw new KitError("conflict", "stale");
		});
		const submission = f.controller.submitApproval({ batch_id: "b1", call_id: "c1", result: "allow" });
		f.ready();
		await expect(submission).rejects.toThrow("stale");
		expect(f.controller.getSnapshot().approvals).toEqual([]);
		f.controller.dispose();
	});
	it("同一审批并发提交只执行一个 POST", async () => {
		const f = fixture();
		f.setApprovals(pending);
		const decision = { batch_id: "b1", call_id: "c1", result: "allow" as const };
		const first = f.controller.submitApproval(decision);
		await expect(f.controller.submitApproval(decision)).rejects.toThrow("正在提交");
		f.ready();
		await first;
		expect(f.submitToolApproval).toHaveBeenCalledOnce();
		f.controller.dispose();
	});
});

describe("approval review identity", () => {
	it("没有传输 cursor 时，迟到的查询不能覆盖流中新到的待审批集合", async () => {
		const f = fixture();
		const connected = f.controller.connect();
		f.ready(null);
		await connected;
		let resolveQuery: (value: ToolApprovalsResponse) => void = () => undefined;
		f.client.toolApprovals.mockImplementationOnce(
			() => new Promise<ToolApprovalsResponse>((resolve) => (resolveQuery = resolve)),
		);
		const refreshing = f.controller.refreshApprovals();
		f.event({
			event_id: "request-new",
			type: "tool_approval_request",
			content: [
				{ type: "data", data: { batch_id: "b2", call_id: "c2", name: "run", arguments: "{}", tool_type: "builtin" } },
			],
		});
		f.event({
			event_id: "status-new",
			type: "session_status",
			metadata: {
				status: "idle",
				stop_reason: { type: "requires_action", pending_batch_id: "b2", pending_call_ids: ["c2"] },
			},
		});
		resolveQuery(pending);
		await refreshing;
		expect(f.controller.getSnapshot().approvals).toMatchObject([{ batch_id: "b2", call_id: "c2" }]);
		expect(f.controller.getSnapshot()).toMatchObject({ phase: "requires_action", canSend: false, lastCursor: null });
		f.controller.dispose();
	});

	it.each([false, true])("审批查询期间的重复帧不会屏蔽最新参数，参数变化=%s", async (changed) => {
		const f = fixture();
		f.setApprovals(pending);
		const connected = f.controller.connect();
		f.ready();
		await connected;
		const event: SessionEvent = {
			event_id: "duplicate",
			type: "message",
			role: "assistant",
			content: [{ type: "text", text: "ready for review" }],
		};
		f.event(event, "epoch:1");
		await f.controller.refreshApprovals();
		f.client.toolApprovals.mockImplementationOnce(async () => {
			f.event(structuredClone(event), "epoch:2");
			return {
				...pending,
				requests: pending.requests.map((request) => ({
					...request,
					arguments: changed ? '{"command":"changed"}' : request.arguments,
				})),
			};
		});
		const submission = f.controller.submitApproval({ batch_id: "b1", call_id: "c1", result: "allow" });
		if (changed) {
			await expect(submission).rejects.toThrow("参数已经变化");
			expect(f.submitToolApproval).not.toHaveBeenCalled();
		} else {
			await submission;
			expect(f.submitToolApproval).toHaveBeenCalledOnce();
		}
		expect(f.client.toolApprovals).toHaveBeenCalledTimes(2);
		f.controller.dispose();
	});

	it.each(["event", "reset", "ready"] as const)("提交前查询被 %s 失效后不能使用旧集合批准", async (change) => {
		const f = fixture();
		const connected = f.controller.connect();
		f.ready(null);
		await connected;
		f.event({ event_id: "r1", type: "tool_approval_request", content: [{ type: "data", data: pending.requests[0] }] });
		const status: SessionEvent = {
			event_id: "status",
			type: "session_status",
			metadata: {
				status: "idle",
				stop_reason: { type: "requires_action", pending_batch_id: "b1", pending_call_ids: ["c1"] },
			},
		};
		f.event(status);
		f.setApprovals(pending);
		await f.controller.refreshApprovals();
		f.client.toolApprovals.mockImplementationOnce(async () => {
			if (change === "event") f.event({ ...status, event_id: "status-new" });
			else if (change === "reset") f.reset();
			else f.ready(null);
			expect(f.controller.getSnapshot().approvals).toMatchObject([
				{ batch_id: "b1", call_id: "c1", actionable: true, status: "pending" },
			]);
			return pending;
		});
		await expect(f.controller.submitApproval({ batch_id: "b1", call_id: "c1", result: "allow" })).rejects.toThrow(
			"审批状态已经变化",
		);
		expect(f.client.toolApprovals).toHaveBeenCalledTimes(2);
		expect(f.submitToolApproval).not.toHaveBeenCalled();
		f.controller.dispose();
	});
});

describe("send response acknowledgement", () => {
	it("POST event_ids 回填不携带 client_message_id 的用户事件", async () => {
		const f = fixture();
		const onAcknowledged = vi.fn();
		f.sendMessage.mockImplementationOnce(async () => {
			f.event({ event_id: "u", type: "message", role: "user", content: [{ type: "text", text: "same" }] }, "e:1");
			expect(onAcknowledged).not.toHaveBeenCalled();
			return { session_id: "s1", accepted: true, event_ids: ["u"] };
		});
		const sent = f.controller.send("same", { onAcknowledged });
		f.ready();
		await expect(sent).resolves.toBeUndefined();
		expect(onAcknowledged.mock.calls).toEqual([[["u"]]]);
		expect(f.sendMessage).toHaveBeenCalledWith("s1", { text: "same", client_message_id: expect.any(String) });
		expect(f.controller.getSnapshot().messages).toMatchObject([{ id: "u", status: "done" }]);
		f.controller.dispose();
	});
	it.each([
		{ session_id: "s1", accepted: false, event_ids: ["old"] },
		{ session_id: "other", accepted: true, event_ids: ["old"] },
		{ session_id: "s1", accepted: true, event_ids: [] },
	])("未受理、其他会话或空回执不能认领本轮事件 %o", async (response) => {
		const f = fixture();
		f.sendMessage.mockResolvedValueOnce(response);
		const onAcknowledged = vi.fn();
		const sent = f.controller.send("draft", { onAcknowledged });
		f.ready();
		await sent;
		expect(onAcknowledged.mock.calls).toEqual([[[]]]);
		f.controller.dispose();
	});
});

describe("send attachments 透传", () => {
	it("attachments 透传进 sendMessage 请求体；缺省不携带", async () => {
		const f = fixture();
		const sending = f.controller.send("hi", { attachments: [{ file_id: "f1", filename: "a.csv" }] });
		f.ready();
		await sending;
		expect(f.sendMessage).toHaveBeenCalledWith("s1", {
			text: "hi",
			client_message_id: expect.any(String),
			attachments: [{ file_id: "f1", filename: "a.csv" }],
		});
		// 乐观气泡同步携带附件分片，供气泡展示
		expect(f.controller.getSnapshot().messages[0]?.parts).toMatchObject([
			{ type: "attachment", file: { file_id: "f1" } },
			{ type: "text", text: "hi" },
		]);
		const plain = fixture();
		const sendingPlain = plain.controller.send("plain");
		plain.ready();
		await sendingPlain;
		expect(plain.sendMessage).toHaveBeenCalledWith("s1", { text: "plain", client_message_id: expect.any(String) });
		plain.controller.dispose();
		f.controller.dispose();
	});
});
