import { expect, it } from "vitest";
import { compactSteps, compactSummary } from "./compact.ts";
import strings from "./strings.ts";

const zh = strings["zh-CN"];
const read = {
	id: "step-1",
	type: "tool",
	name: "read_file",
	toolId: "read-1",
	status: "running",
	input: "private.csv",
} as const;

it("按调用区分审批，混合失败与并发时保留异常，不展示原始操作对象", () => {
	const failed = { ...read, id: "step-2", toolId: "read-2", status: "error" } as const;
	expect(compactSummary([read, failed], zh, true, new Map([["step-2", "confirm"]])).label).toBe(
		"正在读取文件… · 1 项失败",
	);
	expect(compactSummary([read, failed], zh, true, new Map([["step-1", "confirm"]])).label).toBe("等待确认 · 1 项失败");
	expect(compactSummary([read, { ...read, toolId: "read-3" }], zh, true).label).toBe("正在处理…");
	expect(compactSummary([{ ...read, name: "private_extension" }], zh, true).label).toBe("正在处理…");
	expect(compactSummary([{ ...read, name: "kit_ask_user" }], zh, true).label).toBe("等待回答");
});

it("思考没有独立结束帧时，进度跟随新步骤，正文出现后转为历史", () => {
	const thought = { type: "reasoning", text: "…", status: "streaming" } as const;
	expect(compactSummary(compactSteps([thought], false), zh, true).label).toBe("正在思考…");
	expect(compactSummary(compactSteps([thought, read], false), zh, true).label).toBe("正在读取文件…");
	expect(compactSummary(compactSteps([thought], true), zh, false).label).toBe("查看思考");
	expect(thought.status).toBe("streaming");
});

it("步骤间隙保留进度，中断与失败不能显示为普通历史", () => {
	const done = { ...read, status: "done" } as const;
	expect(compactSummary([done], zh, true).label).toBe("正在处理…");
	expect(compactSummary([done], zh, false).label).toBe("查看过程");
	expect(compactSummary([{ type: "reasoning", text: "", status: "interrupted" }], zh, false).label).toBe("已中断");
	const failed = { ...read, status: "error" } as const;
	expect(compactSummary([failed], zh, true).label).toBe("正在处理… · 1 项失败");
	expect(compactSummary([failed], zh, false).label).toBe("1 项失败");
	expect(compactSummary([failed, done], zh, false).label).toBe("1 项失败");
});
