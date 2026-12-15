import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionEvent } from "../protocol/index.ts";
import type { ChatProvider, StreamSessionOptions } from "../providers/contract.ts";
import { createChatController } from "./controller.ts";

const message = (text: string, status = "in_progress"): SessionEvent => ({
	event_id: "answer",
	type: "message",
	role: "assistant",
	content: [{ type: "text", text }],
	metadata: { event_status: status },
});
const idle: SessionEvent = { event_id: "end", type: "session_status", metadata: { status: "idle" } };

function openConflict(extra: SessionEvent[] = []) {
	const partial = { data: [...extra, message("历史原文")], next_page_token: null };
	const list = vi
		.fn<NonNullable<ChatProvider["listEvents"]>>()
		.mockResolvedValueOnce(partial)
		.mockResolvedValueOnce(partial)
		.mockResolvedValue({ data: [message("最终结果", "completed"), idle], next_page_token: null });
	const status = vi.fn(async () => "running");
	let stream!: StreamSessionOptions;
	const controller = createChatController(
		{
			listEvents: list,
			readRemoteStatus: status,
			async stream(_, options = {}) {
				stream = options;
				await new Promise<void>((resolve) =>
					options.signal?.addEventListener("abort", () => resolve(), { once: true }),
				);
			},
			sendMessage: vi.fn(),
			interrupt: vi.fn(),
			toolApprovals: vi.fn(),
			submitToolApproval: vi.fn(),
		},
		"s",
	);
	const connected = controller.connect();
	stream.onReady?.({ sessionId: "s", replayed: 0 });
	stream.onEvent?.(message("实时改写"), "epoch:1");
	return { controller, connected, stream, list, status };
}

it("推理完成后仍等待另一条生成中的冲突消息", async () => {
	vi.useFakeTimers();
	const reasoning = (text: string, status?: string) => ({
		...message(text, status),
		type: "reasoning",
		event_id: "thought",
	});
	const f = openConflict([reasoning("甲")]);
	try {
		f.stream.onEvent?.(reasoning("乙"), "epoch:2");
		await vi.advanceTimersByTimeAsync(0);
		f.stream.onEvent?.(reasoning("结论", "completed"), "epoch:3");
		await vi.advanceTimersByTimeAsync(10_000);
		f.stream.onEvent?.(message("实时改写继续"), "epoch:4");
		await vi.advanceTimersByTimeAsync(10_000);
		expect(f.list).toHaveBeenCalledTimes(2);
		expect(f.controller.connected).toBe(false);
		f.stream.onEvent?.(message("完整答复", "completed"), "epoch:5");
		await f.connected;
		expect(f.controller.getSnapshot().lastCursor).toBe("epoch:5");
	} finally {
		f.controller.dispose();
		await f.connected.catch(() => undefined);
		vi.useRealTimers();
	}
});

describe("生成中同一事件的非前缀文本冲突", () => {
	let f: ReturnType<typeof openConflict>;
	beforeEach(async () => {
		vi.useFakeTimers();
		f = openConflict();
		await vi.advanceTimersByTimeAsync(0);
	});
	afterEach(async () => {
		f.controller.dispose();
		await f.connected.catch(() => undefined);
		vi.useRealTimers();
	});

	it("保留首份历史，冲突消息完成后直接恢复，无需补查", async () => {
		await vi.advanceTimersByTimeAsync(14_999);
		expect(f.controller.getSnapshot()).toMatchObject({
			historyLoaded: true,
			canSend: false,
			streamError: null,
			messages: [{ parts: [{ text: "历史原文" }] }],
		});
		f.stream.onEvent?.(message("完整答复", "completed"), "epoch:2");
		await vi.advanceTimersByTimeAsync(0);
		expect(f.controller.getSnapshot()).toMatchObject({
			connection: "connected",
			lastCursor: "epoch:2",
			messages: [{ parts: [{ text: "完整答复" }] }],
		});
		expect(f.list).toHaveBeenCalledTimes(2);
		expect(f.status).not.toHaveBeenCalled();
	});

	it("仅冲突消息变化重置 15 秒静默期，重复帧、心跳和其他消息均不延期", async () => {
		await vi.advanceTimersByTimeAsync(10_000);
		f.stream.onEvent?.(message("实时改写继续"), "epoch:2");
		await vi.advanceTimersByTimeAsync(10_000);
		f.stream.onEvent?.(message("实时改写继续"), "epoch:3");
		f.stream.onPing?.(Date.now());
		f.stream.onEvent?.({ ...message("其他消息", "completed"), event_id: "other" }, "epoch:4");
		await vi.advanceTimersByTimeAsync(4_999);
		expect(f.list).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(f.list).toHaveBeenCalledTimes(3);
		expect(f.controller.connected).toBe(true);
	});

	it("持续生成也在 60 秒上限补查", async () => {
		for (let i = 1; i <= 5; i++) {
			await vi.advanceTimersByTimeAsync(10_000);
			f.stream.onEvent?.(message(`实时改写 ${i}`), `epoch:${i + 1}`);
		}
		await vi.advanceTimersByTimeAsync(9_999);
		expect(f.list).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(f.list).toHaveBeenCalledTimes(3);
		expect(f.controller.connected).toBe(true);
	});

	it("主会话 idle 立即补查并采用历史完成快照", async () => {
		f.stream.onEvent?.(idle, "epoch:2");
		await vi.advanceTimersByTimeAsync(0);
		expect(f.list).toHaveBeenCalledTimes(3);
		expect(f.controller.getSnapshot()).toMatchObject({
			canSend: true,
			messages: [{ parts: [{ text: "最终结果" }] }],
		});
	});

	it("关闭会话立即取消等待，不再查询", async () => {
		f.controller.dispose();
		await expect(f.connected).rejects.toMatchObject({ code: "conflict" });
		expect(f.stream.signal?.aborted).toBe(true);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(f.list).toHaveBeenCalledTimes(2);
		expect(f.status).not.toHaveBeenCalled();
	});
});
