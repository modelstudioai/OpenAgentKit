import { describe, expect, it, vi } from "vitest";
import { type EventsPage, KitError, type SessionEvent, type ToolApprovalsResponse } from "../protocol/index.ts";
import type { ChatProvider, StreamSessionOptions } from "../providers/contract.ts";
import { createChatController } from "./controller.ts";

function fixture(listEvents?: ChatProvider["listEvents"]) {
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

describe("独立历史与实时订阅", () => {
	it("先连实时流，完整读取历史后一次性合并交叉到达的快照", async () => {
		let finishPage!: (page: EventsPage) => void;
		const secondPage = new Promise<EventsPage>((resolve) => {
			finishPage = resolve;
		});
		const list = vi
			.fn<NonNullable<ChatProvider["listEvents"]>>()
			.mockResolvedValueOnce({ data: [historyMessage("a", "旧消息")], next_page_token: "opaque-next" })
			.mockReturnValueOnce(secondPage);
		const f = fixture(list);
		const connected = f.controller.connect();
		expect(list).not.toHaveBeenCalled();
		f.ready("epoch:0");
		await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
		expect(list).toHaveBeenLastCalledWith("s1", expect.objectContaining({ pageToken: "opaque-next", limit: 100 }));
		f.event(historyMessage("b", "完整快照"), "epoch:1");
		f.event(historyMessage("c", "新消息"), "epoch:2");
		expect(f.controller.getSnapshot()).toMatchObject({ messages: [], canSend: false });
		finishPage({ data: [historyMessage("b", "部分", "in_progress")], next_page_token: null });
		await connected;
		expect(f.controller.getSnapshot()).toMatchObject({
			canSend: true,
			lastCursor: "epoch:2",
			messages: [{ parts: [expect.objectContaining({ text: "旧消息完整快照新消息" })] }],
		});
		f.controller.dispose();
	});

	it("有效游标续传，reset 后重新分页，期间保留原有消息", async () => {
		let finishPage!: (page: EventsPage) => void;
		const nextHistory = new Promise<EventsPage>((resolve) => {
			finishPage = resolve;
		});
		const list = vi
			.fn<NonNullable<ChatProvider["listEvents"]>>()
			.mockResolvedValueOnce({ data: [historyMessage("a", "历史")], next_page_token: null })
			.mockReturnValueOnce(nextHistory);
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
		expect(list).toHaveBeenCalledOnce();
		f.fail(error);
		await vi.waitFor(() => expect(f.stream).toHaveBeenCalledTimes(3));
		f.reset();
		f.ready("next:0");
		expect(f.controller.getSnapshot()).toMatchObject({
			canSend: false,
			messages: [{ parts: [expect.objectContaining({ text: "历史实时" })] }],
		});
		finishPage({ data: [historyMessage("c", "补齐后的历史")], next_page_token: null });
		await f.controller.connect();
		expect(list).toHaveBeenCalledTimes(2);
		expect(f.controller.getSnapshot()).toMatchObject({
			lastCursor: "next:0",
			messages: [{ parts: [expect.objectContaining({ text: "补齐后的历史" })] }],
		});
		expect(f.sendMessage).not.toHaveBeenCalled();
		f.controller.dispose();
	});

	it("关闭会话同时取消历史与实时，已发出的迟到页不提交", async () => {
		let finishPage!: (page: EventsPage) => void;
		const page = new Promise<EventsPage>((resolve) => {
			finishPage = resolve;
		});
		const list = vi.fn<NonNullable<ChatProvider["listEvents"]>>().mockReturnValue(page);
		const f = fixture(list);
		const rejected = expect(f.controller.connect()).rejects.toBeDefined();
		f.ready("epoch:0");
		const signal = list.mock.calls[0]?.[1]?.signal;
		expect(signal?.aborted).toBe(false);
		f.controller.dispose();
		await rejected;
		expect(signal?.aborted).toBe(true);
		expect(f.stream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
		finishPage({ data: [historyMessage("late", "迟到")], next_page_token: null });
		await Promise.resolve();
		expect(f.controller.getSnapshot().messages).toEqual([]);
	});

	it("历史分页失败不会发布半份历史，退避时重新订阅并分页", async () => {
		const list = vi
			.fn<NonNullable<ChatProvider["listEvents"]>>()
			.mockResolvedValueOnce({ data: [historyMessage("incomplete", "半份历史")], next_page_token: "next" })
			.mockRejectedValueOnce(new KitError("provider_error", "下一页暂不可用", { retryable: true }))
			.mockResolvedValueOnce({ data: [historyMessage("complete", "完整历史")], next_page_token: null });
		const f = fixture(list);
		const connected = f.controller.connect();
		f.ready("first:0");
		await vi.waitFor(() => expect(f.stream).toHaveBeenCalledTimes(2));
		expect(f.stream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
		expect(f.controller.getSnapshot()).toMatchObject({ messages: [], canSend: false, lastCursor: null });
		f.ready("next:0");
		await connected;
		expect(f.controller.getSnapshot()).toMatchObject({
			lastCursor: "next:0",
			messages: [{ parts: [expect.objectContaining({ text: "完整历史" })] }],
		});
		f.controller.dispose();
	});

	it("历史分页从实时 ready 开始计时，超时取消本次历史读取和订阅", async () => {
		vi.useFakeTimers();
		const list = vi.fn<NonNullable<ChatProvider["listEvents"]>>(() => new Promise(() => {}));
		const f = fixture(list);
		const connected = f.controller.connect().catch(() => undefined);
		try {
			await vi.advanceTimersByTimeAsync(20_000);
			f.ready("epoch:0");
			const signal = list.mock.calls[0]?.[1]?.signal;
			expect(signal).toBeDefined();
			await vi.advanceTimersByTimeAsync(29_999);
			expect(signal?.aborted).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			expect(signal?.aborted).toBe(true);
			expect(f.stream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
			expect(f.controller.getSnapshot().streamError?.message).toBe("读取会话历史超时");
		} finally {
			f.controller.dispose();
			await connected;
			vi.useRealTimers();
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
		f.sendMessage.mockImplementationOnce(async () => {
			f.event({ event_id: "u", type: "message", role: "user", content: [{ type: "text", text: "same" }] }, "e:1");
			return { session_id: "s1", accepted: true, event_ids: ["u"] };
		});
		const sent = f.controller.send("same");
		f.ready();
		await sent;
		expect(f.controller.getSnapshot().messages).toMatchObject([{ id: "u", status: "done" }]);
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

describe("本机命令审批", () => {
	function preview(callId: string): ToolApprovalsResponse {
		const batchId = `kit-bash-${callId}`;
		return {
			requires_action: true,
			batch_id: batchId,
			pending_call_ids: [callId],
			requests: [
				{
					batch_id: batchId,
					call_id: callId,
					request_event_id: null,
					name: "local_bash",
					tool_type: "local_bash",
					actionable: true,
					arguments: { command: `echo ${callId}`, cwd: "/tmp/project" },
				},
			],
		};
	}
	function notice(page: ToolApprovalsResponse): SessionEvent {
		return {
			event_id: "turn",
			type: "session_status",
			content: [
				{
					type: "data",
					data: {
						session_status: "idle",
						stop_reason: {
							type: "requires_action",
							pending_batch_id: page.batch_id,
							pending_call_ids: page.pending_call_ids,
						},
					},
				},
			],
		};
	}
	it.each(["history", "live"])("%s 只通过审批 GET 展示操作参数，连续调用逐项确认", async (mode) => {
		const first = preview("first");
		const second = preview("second");
		const f = fixture(async () => ({ data: mode === "history" ? [notice(first)] : [], next_page_token: null }));
		f.setApprovals(first);
		const connected = f.controller.connect();
		f.ready();
		await connected;
		if (mode === "live") f.event(notice(first));
		await vi.waitFor(() => expect(f.controller.getSnapshot().approvals[0]).toMatchObject(first.requests[0]!));
		expect(f.submitToolApproval).not.toHaveBeenCalled();
		f.submitToolApproval.mockImplementationOnce(async () => {
			f.setApprovals(second);
			return { session_id: "s1", accepted: true, event_ids: [] };
		});
		await f.controller.submitApproval({ batch_id: first.batch_id!, call_id: "first", result: "allow" });
		expect(f.controller.getSnapshot().approvals).toMatchObject(second.requests);
		expect(f.submitToolApproval).toHaveBeenCalledTimes(1);
		f.controller.dispose();
	});
	it.each(["history", "live"])("原生 MA 在 %s 按待处理函数 ID 请求审批详情", async (mode) => {
		const page = preview("call-ma");
		const event: SessionEvent = {
			event_id: "waiting-ma",
			type: "session_status",
			metadata: {
				status: "idle",
				stop_reason: {
					type: "requires_action",
					pending_function_call_ids: ["call-ma"],
				},
			},
		};
		const f = fixture(async () => ({ data: mode === "history" ? [event] : [], next_page_token: null }));
		f.setApprovals(page);
		const connected = f.controller.connect();
		f.ready();
		await connected;
		if (mode === "live") f.event(event);
		await vi.waitFor(() => expect(f.controller.getSnapshot().approvals).toMatchObject(page.requests));
		expect(f.submitToolApproval).not.toHaveBeenCalled();
		f.controller.dispose();
	});
	it("首次获取审批详情前，直接提交的本机命令决定无效", async () => {
		const first = preview("unseen");
		const f = fixture();
		const connected = f.controller.connect();
		f.ready();
		await connected;
		f.setApprovals(first);
		await expect(
			f.controller.submitApproval({ batch_id: first.batch_id!, call_id: "unseen", result: "allow" }),
		).rejects.toThrow("请先查看待确认的本机命令");
		expect(f.submitToolApproval).not.toHaveBeenCalled();
		f.controller.dispose();
	});
	it("审批 GET 失败保留只读刷新入口，未加载命令无法确认", async () => {
		const first = preview("retry");
		const f = fixture();
		const connected = f.controller.connect();
		f.ready();
		await connected;
		f.client.toolApprovals.mockRejectedValueOnce(new Error("offline"));
		f.event(notice(first));
		await vi.waitFor(() => expect(f.client.toolApprovals).toHaveBeenCalledOnce());
		expect(f.controller.getSnapshot().approvals[0]).toMatchObject({
			actionable: false,
			tool_type: "local_bash",
			arguments: null,
		});
		f.setApprovals(first);
		await expect(
			f.controller.submitApproval({ batch_id: first.batch_id!, call_id: "retry", result: "allow" }),
		).rejects.toThrow();
		expect(f.submitToolApproval).not.toHaveBeenCalled();
		await f.controller.refreshApprovals();
		expect(f.controller.getSnapshot().approvals).toMatchObject(first.requests);
		f.controller.dispose();
	});
});
