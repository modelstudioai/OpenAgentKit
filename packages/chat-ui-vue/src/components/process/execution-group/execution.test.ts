// @vitest-environment jsdom
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { ExecutionGroup, type ProcessPart } from "./index.ts";

const parts: ProcessPart[] = [
	{ type: "reasoning", id: "r1", text: "先确认事件流是否已经就绪。", status: "done" },
	{
		type: "tool",
		id: "t1",
		toolId: "call_1",
		name: "read_file",
		status: "done",
		input: { path: "src/app.ts" },
		output: { ok: true },
	},
];

describe("ExecutionGroup（Vue）", () => {
	it("简洁模式的手动展开跨步骤与结束帧保留，切回详细模式后恢复默认", async () => {
		const wrapper = mount(ExecutionGroup, { props: { parts, processDisplay: "compact", messageStreaming: true } });
		const group = wrapper.element as HTMLDetailsElement;
		expect(group.open).toBe(false);
		expect(wrapper.get("summary").text()).toBe("正在处理…");
		group.open = true;
		const tools = Array.from(
			{ length: 20 },
			(_, n): ProcessPart => ({
				type: "tool",
				id: `extra-${n}`,
				toolId: `extra-${n}`,
				name: "read_file",
				status: "done",
			}),
		);
		await wrapper.setProps({ parts: [...parts, ...tools] });
		await wrapper.setProps({ messageStreaming: false });
		expect(wrapper.get("summary").text()).toBe("查看过程");
		expect(group.open).toBe(true);
		await wrapper.setProps({ processDisplay: "detailed" });
		expect(wrapper.get("summary").text()).toBe("已执行");
		expect((wrapper.element as HTMLDetailsElement).open).toBe(false);
	});

	it("同组同一调用 ID 的审批只标在匹配来源与步骤上", () => {
		const cloud = {
			id: "cloud",
			type: "tool",
			name: "read",
			toolSource: "cloud",
			toolId: "shared",
			status: "running",
		} as const;
		const local = { ...cloud, id: "local", name: "kit_local_write", toolSource: "local" } as const;
		const wrapper = mount(ExecutionGroup, {
			props: { parts: [cloud, local], processDisplay: "compact", toolWaits: new Map([["local", "confirm" as const]]) },
		});
		const summaries = wrapper.findAll("summary");
		expect(summaries[0]?.text()).toBe("云端 · 本机 (等待确认)");
		expect(summaries[1]?.text()).toContain("执行中");
		expect(summaries[2]?.text()).toContain("等待确认");
	});

	it("渲染头部状态与每一条过程（步数计数随设计稿 312:14842 移除）", async () => {
		const wrapper = mount(ExecutionGroup, { props: { parts } });
		expect(wrapper.text()).not.toContain("步");
		expect(wrapper.text()).toContain("已执行");
		const steps = wrapper.findAll("details");
		expect(steps.length).toBe(3);
		expect(wrapper.text()).toContain("读取文件");
	});
});
