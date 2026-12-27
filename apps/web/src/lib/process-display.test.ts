import { type ChatMessage, transformSessionEvent } from "@openagentkit/sdk/messages";
import { afterEach, expect, it, vi } from "vitest";
import { processPreference, toolWaits } from "./process-display.ts";

afterEach(() => {
	vi.unstubAllGlobals();
});

it("执行过程偏好按服务与成员隔离，损坏或无法读取时保留详细模式", () => {
	const data = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => data.get(key),
		setItem: (key: string, value: string) => data.set(key, value),
	});
	const preference = processPreference("https://example.org/a", "alice");
	preference.write("compact");
	expect(processPreference("https://example.org/a", "alice").read()).toBe("compact");
	expect(processPreference("https://example.org/b", "alice").read()).toBe("detailed");
	expect(processPreference("https://example.org/a", "bob").read()).toBe("detailed");
	for (const key of data.keys()) data.set(key, "invalid");
	expect(preference.read()).toBe("detailed");
	vi.stubGlobal("localStorage", undefined);
	expect(() => preference.write("compact")).not.toThrow();
	expect(preference.read()).toBe("detailed");
});

it("本机等待状态只匹配本机请求，复用调用 ID 的云端和 MCP 步骤保持独立", () => {
	const messages: ChatMessage[] = [];
	const emit = (identity: string, type: string, thread: string, name: string) => {
		transformSessionEvent({
			messages,
			identity,
			event: {
				event_id: identity,
				type,
				role: type.endsWith("_output") ? "tool" : "assistant",
				metadata: { thread_id: thread },
				content: [{ type: "data", data: { call_id: "same", name, arguments: "{}" } }],
			},
		});
	};
	emit("cloud", "tool_call", "thrd_main", "read");
	emit("mcp", "mcp_call", "thrd_main", "read");
	emit("local", "function_call", "thrd_main", "kit_local_write");
	emit("other", "function_call", "thrd_other", "kit_local_write");
	const message = messages[0]!;
	const [cloud, mcp, local, other] = message.parts.map((p) => p.id!);
	const pending = { request_event_id: "local", call_id: "same", name: "kit_local_write", arguments: {} };
	const state = { enabled: true, awaitingConnection: false, pending };
	const waits = toolWaits("compact", false, message, state);
	expect(waits?.has(cloud!)).toBe(false);
	expect(waits?.has(mcp!)).toBe(false);
	expect(waits?.get(local!)).toBe("confirm");
	expect(waits?.get(other!)).toBe("checking");
	const stale = { ...state, pending: { ...pending, request_event_id: "old" } };
	expect(toolWaits("compact", false, message, stale)?.get(local!)).toBe("checking");
	emit("out", "function_call_output", "thrd_main", "kit_local_write");
	expect(toolWaits("compact", false, message, state)?.has(local!)).toBe(false);
});

it("本机没有执行证据时不显示正在读写，切回详细模式保留原有展示", () => {
	const message: ChatMessage = {
		id: "m",
		role: "assistant",
		status: "streaming",
		parts: [
			{ type: "tool", id: "step", toolId: "call", name: "kit_local_write", toolSource: "local", status: "running" },
		],
	};
	const local = { enabled: false, awaitingConnection: true };
	expect(toolWaits("compact", false, message, { ...local, waitingReason: "catalog" })?.get("step")).toBe("connect");
	expect(toolWaits("compact", false, message, { ...local, waitingReason: "direct" })?.get("step")).toBe("resend");
	expect(toolWaits("compact", false, message, { ...local, errorCode: "targetChanged" })?.get("step")).toBe("paused");
	expect(
		toolWaits("compact", false, message, { ...local, errorCode: "execution", waitingReason: "unbound" })?.get("step"),
	).toBe("unknown");
	expect(toolWaits("compact", false, message, { ...local, errorCode: "receipt" })?.get("step")).toBe("receipt");
	expect(toolWaits("compact", false, message, { ...local, errorCode: "remote" })?.get("step")).toBe("verify");
	expect(toolWaits("detailed", false, message, local)).toBeUndefined();
});
