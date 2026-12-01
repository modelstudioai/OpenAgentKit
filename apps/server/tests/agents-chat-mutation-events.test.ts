import { type ChatMessage, mergeEvent } from "@openagentkit/sdk/messages";
import { expect, it } from "vitest";
import { createAgentsChatGateway } from "../src/gateway/agents-chat.ts";
import { createAgentsEventProjection, parseAgentsItem, toAgentsItemEvent } from "../src/gateway/agents-chat-events.ts";
import { providerResult } from "../src/services/agents-local-tool-result.ts";

const revision = "a".repeat(64);
const data = {
	path: "a.ts",
	revision,
	operation: "update",
	diff: { patch: "@@ -1,1 +1,1 @@\n-a\n+b", added: 1, removed: 1, truncated: false },
} as const;
const identity = { turn_id: "t", call_id: "c", status: "completed" };
const input = {
	...identity,
	id: "call",
	type: "function_call",
	name: "local_edit",
	arguments: { path: data.path, oldString: "private", newString: "new private" },
};
const outputItem = (text: string) => ({
	...identity,
	id: "result",
	type: "function_call_output",
	output: [{ type: "input_text", text }],
	error: null,
});
const history = (raw: unknown) => toAgentsItemEvent(parseAgentsItem(raw, "t"));

it("实际回执的 SSE 与独立历史页生成同一版本和差异，只展示调用路径", () => {
	const result = providerResult({ ok: true, data }, "local_edit");
	if (!result.success) throw new Error("expected write receipt");
	const output = outputItem(result.output);
	const events = [input, output].map(history);
	expect(events[0]?.metadata?.tool_input).toEqual({ path: "a.ts" });
	expect(events[1]?.metadata).toEqual({ turn_id: "t", call_id: "c", tool_name: "local_edit", tool_output: data });
	for (const [i, item] of [input, output].entries()) {
		const fresh = createAgentsEventProjection("s");
		const done = { type: "agent.session.turn.item.done", event_id: item.id, turn_id: "t", session_id: "s", item };
		expect(fresh(done)).toEqual(events[i]);
		expect(fresh(done)).toBeUndefined();
	}
	const failed = providerResult({ ok: false, error: { code: "conflict", message: "请重新读取文件" } }, "local_edit");
	if (failed.success) throw new Error("expected conflict");
	expect(history({ ...output, output: null, error: failed.error })).toMatchObject({
		is_error: true,
		metadata: { tool_name: "local_edit", tool_output: "[conflict] 请重新读取文件" },
	});
});
it("重开聊天从两次独立分页读取工具调用和输出，并还原同一张工具卡", async () => {
	const receipt = providerResult({ ok: true, data }, "local_edit");
	if (!receipt.success) throw new Error("expected write receipt");
	const open = () =>
		createAgentsChatGateway({
			baseUrl: "https://agents.example.test",
			apiKey: "offline",
			fetcher: async (resource) => {
				const url = new URL(String(resource));
				if (url.pathname.endsWith("/turns"))
					return Response.json({ data: [{ id: "t", session_id: "s", status: "completed" }], has_more: false });
				expect(url.pathname).toBe("/agents/sessions/s/turns/t/items");
				expect(url.searchParams.get("limit")).toBe("1");
				if (!url.searchParams.has("after")) return Response.json({ data: [input], has_more: true, last_id: input.id });
				expect(url.searchParams.get("after")).toBe(input.id);
				return Response.json({ data: [outputItem(receipt.output)], has_more: false });
			},
		});
	const first = await open().listEvents("s", { limit: 1 });
	const second = await open().listEvents("s", { limit: 1, pageToken: first.next_page_token! });
	const terminal = await open().listEvents("s", { limit: 1, pageToken: second.next_page_token! });
	const messages: ChatMessage[] = [];
	for (const event of [...first.events, ...second.events, ...terminal.events]) mergeEvent(messages, event, {});
	expect(messages).toHaveLength(1);
	expect(messages[0]?.parts).toEqual([
		expect.objectContaining({
			type: "tool",
			toolId: identity.call_id,
			name: "local_edit",
			input: { path: data.path },
			output: data,
			status: "done",
		}),
	]);
	expect(terminal.next_page_token).toBeNull();
});

it.each([
	["write", "local_write"],
	["edit", "local_edit"],
	["local_write", "local_write"],
	["local_edit", "local_edit"],
	["kit_local_write", "kit_local_write"],
	["kit_local_edit", "kit_local_edit"],
])("%s 已登记的本地别名能恢复同一任务的实际结果和冲突提示", (alias, projected) => {
	const sent = providerResult({ ok: true, data }, alias);
	if (!sent.success) throw new Error("expected write receipt");
	const messages: ChatMessage[] = [];
	const call = history({ ...input, name: alias });
	if (call) mergeEvent(messages, call, {});
	const received = history(outputItem(sent.output))!;
	mergeEvent(messages, received, {});
	expect(messages.flatMap((message) => message.parts)).toEqual([
		expect.objectContaining({ name: projected, toolId: identity.call_id, status: "done", output: data }),
	]);
	const failed = providerResult({ ok: false, error: { code: "conflict", message: "重新读取" } }, alias);
	if (failed.success) throw new Error("expected conflict");
	expect(history({ ...outputItem(""), output: null, error: failed.error })).toMatchObject({
		is_error: true,
		metadata: { tool_name: projected, tool_output: "[conflict] 重新读取" },
	});
	if (alias === "write" || alias === "edit") expect(call).toBeUndefined();
});

it("旧数据保留版本摘要，未知读取结果及其他函数参数不进入聊天", () => {
	expect(history(outputItem(JSON.stringify({ path: data.path, revision })))?.metadata?.tool_output).toEqual({
		path: data.path,
		revision,
	});
	expect(history({ ...input, name: "remote_write" })).toBeUndefined();
	expect(history(outputItem(JSON.stringify({ path: data.path, revision, content: "private" })))).toBeUndefined();
	expect(history({ ...input, call_id: null })?.metadata?.tool_input).toEqual({ path: data.path });
	expect(history({ ...outputItem("{}"), call_id: null })).toBeUndefined();
	const unsafe = { ...data, tool_name: "local_edit", diff: { ...data.diff, patch: "x".repeat(17 * 1024) } };
	expect(history(outputItem(JSON.stringify(unsafe)))?.metadata?.tool_output).toEqual({ path: data.path, revision });
});
