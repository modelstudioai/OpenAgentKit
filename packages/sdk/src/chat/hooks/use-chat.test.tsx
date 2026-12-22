/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ChatProvider, StreamSessionOptions } from "../../providers/contract.ts";
import { type UseChatResult, useChat } from "./use-chat.ts";

it("要求已连接时不为过期会话 ID 中断当前订阅，新建会话默认仍可首发", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const root = createRoot(document.createElement("div"));
	const stream = vi.fn(
		(sessionId: string, options: StreamSessionOptions = {}) =>
			new Promise<void>((resolve) => {
				options.onReady?.({ sessionId, replayed: 0 });
				options.signal?.addEventListener("abort", () => resolve(), { once: true });
			}),
	);
	const provider = {
		stream,
		sendMessage: vi.fn(async () => ({ session_id: "created", accepted: true, event_ids: [] })),
		interrupt: vi.fn(),
		toolApprovals: vi.fn(),
		submitToolApproval: vi.fn(),
	} satisfies ChatProvider;
	let chat!: UseChatResult;
	function View() {
		chat = useChat({ sessionId: "current", provider });
		return null;
	}
	try {
		await act(async () => root.render(<View />));
		await expect(chat.send("草稿", { sessionId: "old", requireConnected: true })).rejects.toMatchObject({
			code: "conflict",
		});
		expect(stream).toHaveBeenCalledTimes(1);
		expect(stream.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
		expect(provider.sendMessage).not.toHaveBeenCalled();
		await act(async () => chat.send("首发", { sessionId: "created" }));
		expect(stream).toHaveBeenCalledTimes(2);
		expect(stream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
		expect(provider.sendMessage).toHaveBeenCalledWith("created", expect.objectContaining({ text: "首发" }));
	} finally {
		await act(async () => root.unmount());
		vi.unstubAllGlobals();
	}
});
