// @vitest-environment jsdom
import type { ChatToolApproval } from "@openagentkit/sdk/chat";
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { ToolApprovalCard } from "./index.ts";

const approval: ChatToolApproval = {
	batch_id: "b1",
	call_id: "c1",
	request_event_id: null,
	name: "write_file",
	arguments: { path: "src/app.ts" },
	tool_type: "function",
	actionable: true,
	status: "pending",
};

describe("ToolApprovalCard（Vue）", () => {
	it("点击允许提交 allow 决策", async () => {
		const onDecision = vi.fn(async () => undefined);
		const wrapper = mount(ToolApprovalCard, {
			props: { approval, onDecision, onRefresh: async () => undefined },
		});
		await wrapper.get("button:last-of-type").trigger("click");
		expect(onDecision).toHaveBeenCalledWith({ batch_id: "b1", call_id: "c1", result: "allow" });
	});

	it("展示工具名与参数摘要", () => {
		const wrapper = mount(ToolApprovalCard, {
			props: { approval, onDecision: async () => undefined, onRefresh: async () => undefined },
		});
		expect(wrapper.text()).toContain("write_file");
		expect(wrapper.text()).toContain("path: src/app.ts");
	});
	it("本机命令展示全部参数和单次工作区授权，取得详情前仅支持刷新", async () => {
		const onRefresh = vi.fn(async () => undefined);
		const shell = { ...approval, name: "local_bash", tool_type: "local_bash" };
		const wrapper = mount(ToolApprovalCard, {
			props: {
				approval: { ...shell, arguments: null, actionable: false },
				onDecision: async () => undefined,
				onRefresh,
			},
		});
		expect(wrapper.text()).not.toContain("允许");
		await wrapper.get("button").trigger("click");
		expect(onRefresh).toHaveBeenCalledOnce();
		const command = `printf ${"x".repeat(150)}`;
		await wrapper.setProps({ approval: { ...shell, arguments: { command, cwd: "/old" } } });
		expect(wrapper.text()).toContain("未提供命令可读写的目录");
		expect(wrapper.text()).not.toContain("可读写当前选中的本机目录");
		await wrapper.setProps({
			approval: { ...shell, arguments: { command, workspace_root: "/tmp/project", cwd: "/tmp/project/work space" } },
		});
		expect(wrapper.get("pre").text()).toContain(command);
		expect(wrapper.get("pre").text()).toContain("/tmp/project/work space");
		expect(wrapper.text()).toContain('目录 "/tmp/project"');
		expect(wrapper.text()).toContain("本次允许仅对这条命令生效");
		expect(wrapper.text()).toContain("可读写当前选中的本机目录");
		expect(wrapper.find("details").exists()).toBe(false);
	});
});
