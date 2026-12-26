import { describe, expect, it } from "vitest";
import type { SessionEvent } from "../protocol/index.ts";
import { mergeEvent } from "./merge.ts";
import type { ChatMessage } from "./types.ts";

function event(
	type: string,
	id: string,
	data: Record<string, unknown>,
	metadata: Record<string, unknown> = {},
): SessionEvent {
	return {
		event_id: `${type}-${id}`,
		type,
		role: type.endsWith("_output") ? "tool" : "assistant",
		content: [{ type: "data", data: { call_id: id, ...data } }],
		metadata: { thread_id: "thrd_a", ...metadata },
	};
}
function parts(...events: SessionEvent[]) {
	const messages: ChatMessage[] = [];
	for (const e of events) mergeEvent(messages, e, {});
	return messages.flatMap((m) => m.parts.filter((p) => p.type === "tool"));
}
describe("工具来源与清单展示", () => {
	it("同名文件按请求来源区分，回填不改名或替换目标，普通自定义函数不猜位置", () => {
		const result = parts(
			event("function_call", "local", { name: "kit_local_read", arguments: { path: "README.md" } }),
			event("function_call_output", "local", { name: "read", arguments: { path: "other" }, output: "local" }),
			event("tool_call", "remote", { name: "read", arguments: { file_path: "/mnt/session/uploads/README.md" } }),
			event("tool_call_output", "remote", { output: "cloud" }),
			event("tool_call", "conflict", { name: "kit_local_read" }),
			event("function_call", "other", { name: "lookup" }),
			event("mcp_call", "cloudMcp", { name: "stock", mcp_server_name: "inventory" }),
		);
		expect(result.map((p) => p.toolSource)).toEqual(["local", "cloud", "cloud", undefined, "cloud"]);
		expect(result[0]).toMatchObject({ name: "kit_local_read", input: { path: "README.md" }, output: "local" });
		expect(result.at(-1)?.extensionLabel).toBe("inventory / stock");
	});
	const tool = "kit_local_mcp_1a2b",
		skill = "kit_local_skill_read_12ab";
	const catalog = event("function_call", "catalog", { name: "kit_local_catalog", arguments: {} });
	const output = JSON.stringify({
		tools: [
			{ type: "function", name: tool, description: "本机 MCP inventory / lookup_stock：不显示这段说明" },
			{ type: "function", name: skill, description: "本机 Skill 发布检查（项目.agents）。不显示这段说明" },
		],
	});
	const response = event("function_call_output", "catalog", { output });
	const use = event("function_call", "use", {
		name: "kit_local_call",
		arguments: JSON.stringify({ name: tool, arguments: {} }),
	});
	it("只用调用时同线程已成功回填的名称，新清单不改写旧步骤", () => {
		const entries = parts(
			catalog,
			response,
			use,
			event("function_call", "skill", { name: "kit_local_call", arguments: { name: skill, arguments: {} } }),
			event("function_call", "new", { name: "kit_local_catalog", arguments: {} }),
			event("function_call_output", "new", { output: '{"tools":[]}' }),
			event("function_call", "later", { name: "kit_local_call", arguments: { name: tool } }),
		);
		expect(entries.map((p) => p.extensionLabel)).toEqual([
			undefined,
			"inventory / lookup_stock",
			"发布检查（项目.agents）",
			undefined,
			undefined,
		]);
	});
	it.each([
		event("tool_call_output", "catalog", { output }),
		event("function_call_output", "catalog", { output }, { thread_id: "thrd_b" }),
		event("function_call_output", "catalog", { output }, { session_thread_id: "thrd_b" }),
		event("function_call_output", "catalog", { output }, { event_status: "failed" }),
		event("function_call_output", "catalog", { output, is_error: true }),
		event("function_call_output", "catalog", { output: '{"tools":' }),
		event("function_call_output", "other", { output }),
	])("错误或跨线程的清单不提供别名 %#", (bad) => {
		expect(parts(catalog, bad, use).at(-1)?.extensionLabel).toBeUndefined();
		expect(parts(bad, catalog, use).at(-1)?.extensionLabel).toBeUndefined();
	});
	it("复用清单调用 ID 不串用其他主线程回执，失败状态也不因回合结束而变为成功", () => {
		const other = { thread_id: "thrd_b" };
		const old = [
			{ ...catalog, metadata: other },
			{ ...response, metadata: other },
		];
		expect(parts(...old, catalog, use).at(-1)?.extensionLabel).toBeUndefined();
		const failed = event("function_call_output", "catalog", { output }, { event_status: "failed" });
		expect(
			parts(catalog, failed, {
				type: "session_status",
				metadata: { status: "idle", stop_reason: { type: "end_turn" } },
			})[0]?.status,
		).toBe("error");
	});
});
