// @vitest-environment jsdom
import type { ChatMessage } from "@openagentkit/sdk/messages";
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { h } from "vue";
import { AttachmentFileCard } from "../attachments/index.ts";
import { CircleXIcon, InfoIcon } from "../icons/index.ts";
import { Message } from "./index.ts";

describe("Message（Vue）", () => {
	it("工作区多附件按原顺序独立放在气泡上方，失败和中断提示排在正文外", async () => {
		const message: ChatMessage = {
			id: "files",
			role: "user",
			status: "failed",
			parts: [
				{ type: "text", id: "text", text: "帮我核对" },
				{ type: "attachment", id: "a1", file: { file_id: "file-1", filename: "核对表.xlsx" } },
				{ type: "attachment", id: "a2", file: { file_id: "file-2" } },
			],
		};
		const wrapper = mount(Message, {
			props: { variant: "workspace", message, onArtifactOpen: vi.fn(), onArtifactDownload: vi.fn() },
		});
		expect(wrapper.findAllComponents(AttachmentFileCard).map((card) => card.props("item").name)).toEqual([
			"核对表.xlsx",
			"file-2",
		]);
		expect(wrapper.find("button").exists()).toBe(false);
		const [files, bubble, status] = wrapper.element.children;
		expect(files?.textContent).toContain("核对表.xlsx");
		expect(bubble?.textContent).toBe("帮我核对");
		expect(status?.textContent).toBe("发送失败");
		expect(wrapper.get('[role="status"]').element).toBe(status);
		expect(wrapper.findComponent(CircleXIcon).exists()).toBe(true);
		await wrapper.setProps({ message: { ...message, status: "interrupted", parts: message.parts.slice(0, 1) } });
		expect([...wrapper.element.children].map((node) => node.textContent)).toEqual(["帮我核对", "已中断"]);
		expect(wrapper.findComponent(CircleXIcon).exists()).toBe(false);
		expect(wrapper.findComponent(InfoIcon).exists()).toBe(true);
	});

	it("只发附件时不画空白气泡且保留上传件插槽，发送失败仍有独立提示", async () => {
		const message: ChatMessage = {
			id: "only-file",
			role: "user",
			status: "done",
			parts: [
				{ type: "attachment", id: "a", file: { file_id: "file-1", filename: "单据.pdf" } },
				{ type: "text", id: "blank", text: "  \n " },
			],
		};
		const wrapper = mount(Message, {
			props: { variant: "workspace", message },
			slots: { attachment: ({ part }) => h("span", part.file.filename) },
		});
		expect(wrapper.element.children).toHaveLength(1);
		expect(wrapper.text()).toBe("单据.pdf");
		expect(wrapper.find("button").exists()).toBe(false);
		await wrapper.setProps({ message: { ...message, status: "failed" } });
		expect([...wrapper.element.children].map((node) => node.textContent)).toEqual(["单据.pdf", "发送失败"]);
	});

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

	it("连续增量合并后再解析 Markdown 和思考，不跨工具拼接，也不改写原快照", () => {
		const message: ChatMessage = {
			id: "a-stream",
			role: "assistant",
			status: "streaming",
			parts: [
				{ type: "text", id: "p1", text: "## 结" },
				{ type: "text", id: "p2", text: "论" },
				{ type: "reasoning", id: "r1", text: "核对", status: "streaming" },
				{ type: "reasoning", id: "r2", text: "结果", status: "done" },
				{ type: "tool", id: "t", toolId: "c", name: "read_file", status: "done" },
				{ type: "reasoning", id: "r3", text: "汇总", status: "failed" },
				{ type: "text", id: "p3", text: "回答" },
			],
		};
		const original = structuredClone(message);
		const wrapper = mount(Message, { props: { message } });
		expect(wrapper.get("h2").text()).toBe("结论");
		const steps = wrapper.findAll('[aria-label="思考过程"]');
		expect(steps).toHaveLength(2);
		expect(steps[0]?.text()).toContain("核对结果");
		expect(steps[1]?.text()).toContain("思考失败");
		expect(wrapper.get('[aria-label="执行过程"] summary').text()).not.toContain("正在执行");
		expect(wrapper.text()).toContain("回答");
		expect(message).toEqual(original);
		wrapper.unmount();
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
