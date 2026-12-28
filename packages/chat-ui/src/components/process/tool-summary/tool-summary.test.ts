import { describe, expect, it } from "vitest";
import { toolSummary } from "./index.ts";
import toolSummaryStrings from "./strings.ts";

describe("工具参数摘要", () => {
	it("解析 JSON 字符串中的已知字段，保留未知工具的原有回退", () => {
		expect(toolSummary({ name: "read_file", input: '{"filename":"src/app.ts"}' }, toolSummaryStrings.en)).toEqual({
			verb: "Read file",
			badge: "app.ts",
		});
		expect(toolSummary({ name: "web_search", input: '{"q":"文档"}' })).toEqual({ verb: "搜索", badge: "文档" });
		expect(toolSummary({ name: "execute_command", input: '{"cmd":"pnpm test"}' })).toEqual({
			verb: "执行命令",
			badge: "pnpm test",
		});
		expect(toolSummary({ name: "custom", input: "纯文本" })).toEqual({ verb: "custom", badge: "纯文本" });
	});

	it("本机调用仅摘取文件名或程序名，参数不参与摘要", () => {
		const name = "kit_local_call";
		const input = { name: "kit_local_write", arguments: { content: "正文", path: "docs/plan.md" } };
		expect(toolSummary({ name, input: JSON.stringify(input) })).toEqual({ verb: "写入文件", badge: "plan.md" });
		expect(toolSummary({ name, input: { name: "kit_local_shell", arguments: { command: "node job.js" } } })).toEqual({
			verb: "执行命令",
			badge: "node",
		});
	});

	it("未知或尚未传完的本机调用不回显原始参数", () => {
		const name = "kit_local_call";
		const input = { name: "kit_local_mcp_other", arguments: { text: "内部内容" } };
		expect(toolSummary({ name, input })).toEqual({ verb: "调用 MCP" });
		expect(toolSummary({ name, input: '{"arguments":{"text":"未完成' })).toEqual({ verb: "调用扩展" });
	});
});

it.each([
	["read", "读取文件"],
	["list", "列出目录"],
	["glob", "查找文件"],
	["grep", "搜索文本"],
	["write", "写入文件"],
	["edit", "编辑文件"],
	["shell", "执行命令"],
])("本机 %s 使用可读名称且不显示正文与命令参数", (name, verb) => {
	const result = toolSummary({
		name: `kit_local_${name}`,
		toolSource: "local",
		input: { path: "docs/file.md", command: "node private", content: "private", new_text: "private", query: "private" },
	});
	expect(result.verb).toBe(verb);
	expect(result.badge).not.toContain("private");
});
