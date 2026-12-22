import { afterEach, describe, expect, it, vi } from "vitest";
import { KitError, type SessionEvent, type ToolApprovalsResponse } from "../protocol/index.ts";
import type { ChatProvider, StreamSessionOptions } from "../providers/contract.ts";
import { createChatController } from "./controller.ts";

const decision = { batch_id: "batch", call_id: "call", result: "allow" } as const;
const guarded = { requireConnected: true };

function approvals(token?: unknown, args = "{}"): ToolApprovalsResponse {
	const request = {
		batch_id: "batch",
		call_id: "call",
		request_event_id: "request",
		name: "search",
		arguments: args,
		tool_type: "builtin",
		actionable: true,
		...(token === undefined ? {} : { review_token: token }),
	};
	return { requires_action: true, batch_id: "batch", pending_call_ids: ["call"], requests: [request] };
}

function fixture(history: SessionEvent[] = []) {
	let transport!: StreamSessionOptions;
	let fail!: (error: unknown) => void;
	const client = {
		stream: vi.fn(
			(_: string, options: StreamSessionOptions = {}) =>
				new Promise<void>((resolve, reject) => {
					transport = options;
					fail = reject;
					options.signal?.addEventListener("abort", () => resolve(), { once: true });
				}),
		),
		listEvents: vi.fn(async () => ({ data: history, next_page_token: null })),
		sendMessage: vi.fn(async () => ({ session_id: "s", accepted: true, event_ids: [] })),
		toolApprovals: vi.fn(async () => approvals()),
		submitToolApproval: vi.fn(async () => ({ session_id: "s", accepted: true, event_ids: ["approval"] })),
		interrupt: vi.fn(),
	} satisfies ChatProvider;
	const controller = createChatController(client, "s", { backoff: { baseMs: 1, jitter: 0 } });
	const ready = (cursor = "epoch:0") => transport.onReady?.({ sessionId: "s", cursor, replayed: 0 });
	return {
		client,
		controller,
		ready,
		async connect() {
			const connected = controller.connect();
			ready();
			await connected;
		},
		event: (event: SessionEvent, cursor: string) => transport.onEvent?.(event, cursor),
		async reconnect(cursor: string) {
			fail(new KitError("provider_error", "断流", { retryable: true }));
			await vi.advanceTimersByTimeAsync(1);
			expect(client.stream).toHaveBeenCalledTimes(2);
			expect(transport.after).toBe(cursor);
		},
	};
}

describe("仅在连接就绪时写入", () => {
	let f: ReturnType<typeof fixture>;
	afterEach(() => f.controller.dispose());

	it("未连接或正在同步时不主动重建历史、不排队提交，恢复后需要显式发送", async () => {
		f = fixture();
		const { client, controller } = f;
		const refuse = async () => {
			await expect(controller.send("草稿", guarded)).rejects.toMatchObject({ code: "conflict" });
			await expect(controller.submitApproval(decision, guarded)).rejects.toMatchObject({ code: "conflict" });
		};
		await refuse();
		expect(client.stream).not.toHaveBeenCalled();
		expect(client.listEvents).not.toHaveBeenCalled();
		const ready = controller.connect();
		await refuse();
		f.ready();
		await ready;
		expect(client.sendMessage).not.toHaveBeenCalled();
		expect(client.toolApprovals).not.toHaveBeenCalled();
		expect(client.submitToolApproval).not.toHaveBeenCalled();
		await controller.send("草稿", { ...guarded, clientMessageId: "id" });
		expect(client.sendMessage).toHaveBeenCalledWith("s", { text: "草稿", client_message_id: "id" });
		expect(client.stream).toHaveBeenCalledTimes(1);
		expect(client.listEvents).toHaveBeenCalledTimes(2);
	});

	it.each([undefined, "fresh"])("仅回传当前审批查询的可选凭据 %s，不暴露给 UI", async (token) => {
		f = fixture();
		await f.connect();
		f.client.toolApprovals.mockResolvedValueOnce(approvals("stale")).mockResolvedValueOnce(approvals(token));
		await f.controller.refreshApprovals();
		expect(f.controller.getSnapshot().approvals[0]).not.toHaveProperty("review_token");
		const input = { ...decision, review_token: "forged" };
		await f.controller.submitApproval(input, guarded);
		expect(f.client.submitToolApproval).toHaveBeenCalledWith(
			"s",
			token ? { ...decision, review_token: token } : decision,
		);
		expect(f.controller.getSnapshot().approvals[0]).not.toHaveProperty("review_token");
		expect(f.client.listEvents).toHaveBeenCalledTimes(2);
	});

	it.each([
		approvals("fresh", '{"command":"changed"}'),
		approvals(" "),
		approvals(null),
		{ ...approvals("fresh"), pending_call_ids: [] },
		{ ...approvals("fresh"), requires_action: false },
	])("参数、凭据或当前批次无效时拒绝提交", async (response) => {
		f = fixture();
		await f.connect();
		await f.controller.refreshApprovals();
		f.client.toolApprovals.mockResolvedValueOnce(response);
		await expect(f.controller.submitApproval(decision, guarded)).rejects.toMatchObject({ code: "conflict" });
		expect(f.client.submitToolApproval).not.toHaveBeenCalled();
	});

	it("提供凭据时必须已审阅相同参数", async () => {
		f = fixture();
		await f.connect();
		f.client.toolApprovals.mockResolvedValueOnce(approvals("fresh"));
		await expect(f.controller.submitApproval(decision, guarded)).rejects.toMatchObject({ code: "conflict" });
		expect(f.client.submitToolApproval).not.toHaveBeenCalled();
	});
});

describe.each(["message", "reasoning"])("%s 断线续传", (type) => {
	it.each([true, false])("在仅完成帧之前断流 %s，不重读历史，保留正文直到显式终稿", async (before) => {
		vi.useFakeTimers();
		const frame = (text?: string, status = "in_progress"): SessionEvent => ({
			type,
			event_id: "e",
			role: "assistant",
			...(text && { content: [{ type: "text", text }] }),
			metadata: { event_status: status },
		});
		const f = fixture([frame("ABC")]);
		const check = (text: string, lastCursor: string) => {
			expect(f.controller.getSnapshot()).toMatchObject({ messages: [{ parts: [{ text }] }], lastCursor });
		};
		try {
			await f.connect();
			f.event(frame("AB"), "epoch:1");
			check("ABC", "epoch:1");
			if (before) await f.reconnect("epoch:1");
			f.event(frame(undefined, "completed"), "epoch:2");
			check("ABC", "epoch:2");
			expect(f.controller.store.getInProgressEvents?.()).toEqual([]);
			if (!before) await f.reconnect("epoch:2");
			f.event(frame("AB", "completed"), "epoch:3");
			f.ready("epoch:3");
			f.event(frame("AB", "completed"), "epoch:3");
			check("AB", "epoch:3");
			expect(f.controller.store.getInProgressEvents?.()).toEqual([]);
			expect(f.client.listEvents).toHaveBeenCalledTimes(2);
			expect(f.client.sendMessage).not.toHaveBeenCalled();
			expect(f.client.submitToolApproval).not.toHaveBeenCalled();
		} finally {
			f.controller.dispose();
			vi.useRealTimers();
		}
	});
});
