import { expect, it } from "vitest";
import { compactSummary } from "./compact.ts";
import strings from "./strings.ts";

const zh = strings["zh-CN"];
const read = { type: "tool", name: "read_file", toolId: "read-1", status: "running", input: "private.csv" } as const;

it("按调用区分审批，混合失败与并发时保留异常，不展示原始操作对象", () => {
	const failed = { ...read, toolId: "read-2", status: "error" } as const;
	expect(compactSummary([read, failed], zh, true, ["read-2"]).label).toBe("正在读取文件… · 1 项失败");
	expect(compactSummary([read, failed], zh, true, ["read-1"]).label).toBe("等待确认 · 1 项失败");
	expect(compactSummary([read, { ...read, toolId: "read-3" }], zh, true).label).toBe("正在处理…");
	expect(compactSummary([{ ...read, name: "private_extension" }], zh, true).label).toBe("正在处理…");
	expect(compactSummary([{ ...read, name: "kit_ask_user" }], zh, true).label).toBe("等待回答");
});

it("步骤间隙保留进度，中断与失败不能显示为普通历史", () => {
	const done = { ...read, status: "done" } as const;
	expect(compactSummary([done], zh, true).label).toBe("正在处理…");
	expect(compactSummary([done], zh, false).label).toBe("查看过程");
	expect(compactSummary([{ type: "reasoning", text: "", status: "interrupted" }], zh, false).label).toBe("已中断");
	expect(compactSummary([{ ...read, status: "error" }, done], zh, false).label).toBe("1 项失败");
});
