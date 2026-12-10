// @vitest-environment jsdom
import type { ChatMessage } from "@openagentkit/sdk/messages";
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { Message } from "./index.ts";

describe("Message（Vue）", () => {
	it("用户消息把协议 token 还原成技能 chip", () => {
		const message: ChatMessage = {
			id: "u1",
			role: "user",
			status: "done",
			parts: [{ type: "text", text: "[使用 Skill:review] 排查一下" }],
		};
		const wrapper = mount(Message, { props: { message, skills: ["review"] } });
		expect(wrapper.find("svg").exists()).toBe(true);
		expect(wrapper.text()).toContain("review");
		expect(wrapper.text()).toContain("排查一下");
	});

	it("用户消息把 @name 输入标记还原成 MCP chip（ADR-0016）", () => {
		const message: ChatMessage = {
			id: "u2",
			role: "user",
			status: "done",
			parts: [{ type: "text", text: "@图像生成 生成耳机 logo" }],
		};
		const chip = mount(Message, { props: { message, mcpServers: ["图像生成"] } });
		expect(chip.text()).toContain("图像生成");
		expect(chip.text()).toContain("生成耳机 logo");
		expect(chip.text()).not.toContain("@图像生成");
		const plain = mount(Message, { props: { message } });
		expect(plain.text()).toContain("@图像生成");
	});

	it("助手消息渲染 Markdown", () => {
		const message: ChatMessage = {
			id: "a1",
			role: "assistant",
			status: "done",
			parts: [{ type: "text", text: "## 结论\n\n- 第一条" }],
		};
		const wrapper = mount(Message, { props: { message } });
		expect(wrapper.find("h2").text()).toBe("结论");
	});

	it("执行过程分片折成 ExecutionGroup", () => {
		const message: ChatMessage = {
			id: "a2",
			role: "assistant",
			status: "done",
			parts: [
				{ type: "reasoning", id: "r1", text: "思考", status: "done" },
				{ type: "tool", id: "t1", toolId: "c1", name: "read_file", status: "done", input: { path: "a.ts" } },
				{ type: "text", text: "结论" },
			],
		};
		const wrapper = mount(Message, { props: { message } });
		expect(wrapper.find("[aria-label='执行过程']").exists()).toBe(true);
		expect(wrapper.text()).not.toContain("步");
	});
});
