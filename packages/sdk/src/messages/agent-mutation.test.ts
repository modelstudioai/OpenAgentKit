import { expect, it } from "vitest";
import type { SessionEvent } from "../protocol/index.ts";
import { mergeEvent } from "./merge.ts";
import type { ChatMessage } from "./types.ts";

it("工具卡按回合和调用归并，回执和调用倒序或隔着下一条消息仍保持归属", () => {
	const messages: ChatMessage[] = [];
	const event = (turn: string, output: boolean): SessionEvent => ({
		type: output ? "function_call_output" : "function_call",
		event_id: turn + (output ? "-out" : "-call"),
		metadata: {
			turn_id: turn,
			call_id: "same",
			tool_name: "local_write",
			...(output ? { tool_output: { path: turn } } : { tool_input: { path: turn } }),
		},
	});
	mergeEvent(messages, event("one", true), {});
	mergeEvent(
		messages,
		{ event_id: "u", type: "message", role: "user", content: [{ type: "text", text: "continue" }] },
		{},
	);
	mergeEvent(messages, event("two", false), {});
	mergeEvent(messages, event("one", false), {});
	mergeEvent(messages, event("two", true), {});
	const parts = messages.flatMap((m) => m.parts.filter((p) => p.type === "tool"));
	expect(parts).toHaveLength(2);
	expect(parts.map((p) => [p.toolId, p.input, p.output, p.status])).toEqual([
		["same", { path: "one" }, { path: "one" }, "done"],
		["same", { path: "two" }, { path: "two" }, "done"],
	]);
	expect(parts[0]!.id).not.toBe(parts[1]!.id);
});

it("原生 MA 按 call_id 将有界写回执解码成差异对象，工具不匹配或超限时保留原文", () => {
	const receipt = {
		tool_name: "local_edit",
		path: "a",
		operation: "update",
		revision: "a".repeat(64),
		diff: { patch: "-old\n+new", added: 1, removed: 1, truncated: false },
	};
	const input = (name: string): SessionEvent => ({
		event_id: "in",
		type: "function_call",
		role: "assistant",
		content: [{ type: "data", data: { call_id: "c", name, arguments: '{"path":"a"}' } }],
	});
	const out = (v: unknown): SessionEvent => ({
		event_id: "out",
		type: "function_call_output",
		role: "tool",
		content: [{ type: "data", data: { call_id: "c", output: JSON.stringify(v) } }],
	});
	const render = (events: SessionEvent[]) => {
		const messages: ChatMessage[] = [];
		for (const event of events) mergeEvent(messages, event, {});
		return messages.flatMap((message) => message.parts).find((part) => part.type === "tool")?.output;
	};
	for (const events of [
		[input("local_edit"), out(receipt)],
		[out(receipt), input("local_edit")],
	]) {
		expect(render(events)).toEqual({
			path: receipt.path,
			operation: receipt.operation,
			revision: receipt.revision,
			diff: receipt.diff,
		});
	}
	expect(render([input("remote_edit"), out(receipt)])).toBe(JSON.stringify(receipt));
	expect(render([input("local_write"), out(receipt)])).toBe(JSON.stringify(receipt));
	expect(render([out(receipt)])).toBe(JSON.stringify(receipt));
	const oversized = { ...receipt, diff: { ...receipt.diff, patch: "a".repeat(17000) } };
	expect(render([input("local_edit"), out(oversized)])).toBe(JSON.stringify(oversized));
});
