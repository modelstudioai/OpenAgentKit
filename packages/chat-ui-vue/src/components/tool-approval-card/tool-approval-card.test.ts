// @vitest-environment jsdom
import type { ChatToolApproval } from "@openagentkit/sdk/chat";
import { flushPromises, mount } from "@vue/test-utils";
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
	it("缺少完整原文时说明原因，只保留拒绝决定", () => {
		const request: ChatToolApproval = {
			...approval,
			name: "write",
			tool_type: "builtin",
			write_blocked: true,
			write_block_reason: "copy_unverified",
		};
		const wrapper = mount(ToolApprovalCard, {
			props: { approval: request, onDecision: vi.fn(), onDenyAndDraft: vi.fn(), onRefresh: vi.fn() },
		});
		expect(wrapper.get('[role="alert"]').text()).toContain("无法核实完整的本机原文");
		expect(wrapper.text()).not.toContain("改为本机任务");
		expect(wrapper.findAll("button").find((b) => b.text() === "允许")?.element.disabled).toBe(true);
	});
	it("冲突的云写不可允许，拒绝并改为本机任务只触发宿主核实", async () => {
		const request: ChatToolApproval = {
			...approval,
			name: "write",
			tool_type: "builtin",
			request_event_id: "req",
			arguments: JSON.stringify({ file_path: "/mnt/session/outputs/TODO.md", content: "<script>text</script>" }),
			write_target: { location: "local", path: "docs/TODO.md" },
			write_blocked: true,
		};
		const onDecision = vi.fn();
		const onDenyAndDraft = vi.fn(async () => undefined);
		const wrapper = mount(ToolApprovalCard, {
			props: { approval: request, onDecision, onDenyAndDraft, onRefresh: vi.fn() },
		});
		expect(wrapper.get("code").text()).toBe("/mnt/session/outputs/TODO.md");
		expect(wrapper.get("pre").text()).toBe("<script>text</script>");
		expect(wrapper.find("script").exists()).toBe(false);
		expect(wrapper.text()).toContain("docs/TODO.md");
		expect(wrapper.get('[role="alert"]').text()).toContain("无法批准");
		const buttons = wrapper.findAll("button");
		const allow = buttons.find((button) => button.text() === "允许")!;
		expect(allow.element.disabled).toBe(true);
		await allow.trigger("click");
		await buttons.find((button) => button.text() === "拒绝并改为本机任务")!.trigger("click");
		expect(onDenyAndDraft).toHaveBeenCalledExactlyOnceWith(request);
		expect(onDecision).not.toHaveBeenCalled();
	});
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

	it("按审批状态区分待补全、待刷新和已提交，不重复给出决策入口", async () => {
		const onRefresh = vi.fn(async () => undefined);
		const incomplete = { ...approval, actionable: false, session_thread_id: "thrd_main" };
		const wrapper = mount(ToolApprovalCard, {
			props: { approval: incomplete, onDecision: vi.fn(), onRefresh, onStop: vi.fn() },
		});
		expect(wrapper.text()).not.toContain("thrd_main");
		expect(wrapper.text()).toContain("信息不完整");
		expect(wrapper.findAll("button").map((button) => button.text())).toEqual(["停止执行", "刷新审批状态"]);
		await wrapper.get("button:last-of-type").trigger("click");
		expect(onRefresh).toHaveBeenCalledOnce();
		for (const status of ["uncertain", "stale", "submitting", "submitted"] as const) {
			await wrapper.setProps({ approval: { ...incomplete, status } });
			expect(wrapper.text()).not.toContain("信息不完整");
			const buttons = wrapper.findAll("button").map((button) => button.text());
			expect(buttons).toEqual(status === "uncertain" || status === "stale" ? ["刷新审批状态"] : []);
		}
	});

	it("直接替换请求后，旧请求的迟到错误不影响新工具的来源和操作", async () => {
		let rejectDecision!: () => void;
		const pending = new Promise<void>((_, reject) => {
			rejectDecision = reject;
		});
		const wrapper = mount(ToolApprovalCard, {
			props: {
				approval,
				onDecision: () => pending,
				onRefresh: vi.fn(),
			},
		});
		await wrapper.get("button").trigger("click");
		expect(wrapper.get("button").text()).toBe("正在提交…");
		expect(wrapper.get("button:last-of-type").text()).toBe("允许");
		await wrapper.setProps({
			approval: { ...approval, request_event_id: "new", server_label: "docs", session_thread_id: "sthr_child" },
		});
		expect(wrapper.text()).toContain("docs");
		expect(wrapper.text()).toContain("sthr_child");
		expect(wrapper.find("button:disabled").exists()).toBe(false);
		rejectDecision();
		await flushPromises();
		expect(wrapper.find('[role="alert"]').exists()).toBe(false);
	});

	it("决策出错后必须成功刷新状态，不能自动重试或提前恢复提交", async () => {
		const onDecision = vi.fn().mockRejectedValue(new Error());
		const onRefresh = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue(undefined);
		const wrapper = mount(ToolApprovalCard, { props: { approval, onDecision, onRefresh } });
		await wrapper.get("button").trigger("click");
		await flushPromises();
		expect(wrapper.get('[role="alert"]').text()).toContain("审批提交失败");
		await wrapper.get("button").trigger("click");
		await flushPromises();
		expect(wrapper.get('[role="alert"]').text()).toContain("刷新失败");
		expect(wrapper.findAll("button").map((button) => button.text())).toEqual(["刷新审批状态"]);
		await wrapper.get("button").trigger("click");
		await flushPromises();
		expect(wrapper.find('[role="alert"]').exists()).toBe(false);
		expect(wrapper.findAll("button").map((button) => button.text())).toEqual(["拒绝", "允许"]);
		expect(onDecision).toHaveBeenCalledOnce();
	});
});
