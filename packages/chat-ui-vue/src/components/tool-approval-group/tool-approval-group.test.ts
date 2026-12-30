// @vitest-environment jsdom
import type { ChatToolApproval } from "@openagentkit/sdk/chat";
import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { ToolApprovalGroup } from "./index.ts";

const base = {
	batch_id: "b1",
	request_event_id: null,
	tool_type: "function",
	actionable: true,
	status: "pending" as const,
};
const approvals: ChatToolApproval[] = [
	{ ...base, call_id: "c1", name: "write_file", arguments: { path: "a.ts" } },
	{ ...base, call_id: "c2", name: "bash", arguments: { command: "ls" } },
];

describe("ToolApprovalGroup（Vue）", () => {
	it("多张审批用翻页切换", async () => {
		const wrapper = mount(ToolApprovalGroup, {
			props: { approvals, onDecision: async () => undefined, onRefresh: async () => undefined },
		});
		expect(wrapper.text()).toContain("1 / 2");
		expect(wrapper.text()).toContain("write_file");
		await wrapper.get("button[aria-label='下一个审批']").trigger("click");
		expect(wrapper.text()).toContain("2 / 2");
		expect(wrapper.text()).toContain("bash");
		const secondStatus = (status: ChatToolApproval["status"]) =>
			approvals.map((item) => (item.call_id === "c2" ? { ...item, status } : item));
		await wrapper.setProps({ approvals: secondStatus("submitting") });
		expect(wrapper.text()).toContain("2 / 2");
		await wrapper.setProps({ approvals: secondStatus("submitted") });
		expect(wrapper.text()).toContain("1 / 2");
		await wrapper.get("button[aria-label='下一个审批']").trigger("click");
		expect(wrapper.text()).toContain("已提交");
	});

	it("同一调用的新请求独立翻页，不沿用参数展开和错误反馈", async () => {
		const wrapper = mount(ToolApprovalGroup, {
			props: {
				approvals: approvals.map((item) => ({ ...item, request_event_id: item.call_id, call_id: "shared" })),
				onDecision: async () => {
					throw new Error();
				},
				onRefresh: async () => undefined,
			},
		});
		wrapper.get("details").element.open = true;
		await wrapper.get("section button").trigger("click");
		await flushPromises();
		expect(wrapper.find('[role="alert"]').exists()).toBe(true);
		expect(wrapper.findAll("section button").map((button) => button.text())).toEqual(["刷新审批状态"]);
		await wrapper.get("button[aria-label='下一个审批']").trigger("click");
		expect(wrapper.text()).toContain("2 / 2");
		expect(wrapper.get("details").element.open).toBe(false);
		expect(wrapper.find('[role="alert"]').exists()).toBe(false);
	});
});
