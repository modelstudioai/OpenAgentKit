import type { ChatMultiAgent } from "@openagentkit/sdk/chat";
import type { ChatMessage } from "@openagentkit/sdk/messages";
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { Chat } from "./index.ts";

const answer: ChatMessage = {
	id: "answer",
	role: "assistant",
	status: "done",
	parts: [{ type: "artifact", id: "main-artifact", artifact: { file_id: "main", filename: "main.txt" } }],
};

describe("Chat 工作区消息", () => {
	it("资源加载后按 MCP 名单还原用户气泡，未知标记保留原文", async () => {
		const messages: ChatMessage[] = [
			{ id: "user", role: "user", status: "done", parts: [{ type: "text", text: "@图像生成 排查 @未知" }] },
		];
		const wrapper = mount(Chat, { props: { messages, variant: "workspace" }, slots: { sender: () => null } });
		expect(wrapper.get("section").text()).toContain("@图像生成 排查 @未知");
		await wrapper.setProps({ mcpServers: [{ name: "图像生成" }] });
		expect(wrapper.get("section").text()).toContain("图像生成 排查 @未知");
		expect(wrapper.get("section").text()).not.toContain("@图像生成");
		wrapper.unmount();
	});

	it("缺省产物卡只展示已接入的操作", async () => {
		const onArtifactDownload = vi.fn();
		const wrapper = mount(Chat, { props: { messages: [answer], onArtifactDownload }, slots: { sender: () => null } });
		expect(wrapper.find('button[aria-label="打开 main.txt"]').exists()).toBe(false);
		await wrapper.get('button[aria-label="下载 main.txt"]').trigger("click");
		expect(onArtifactDownload).toHaveBeenCalledWith("main");
		wrapper.unmount();
	});

	it("长文件名与图标共用一个预览入口，下载独立触发", async () => {
		const filename = "feedback_analysis_2026_12_24_用户调研结果汇总.xlsx";
		const artifact = { file_id: "report", filename, content_type: "application/vnd.ms-excel" };
		const message: ChatMessage = { ...answer, parts: [{ type: "artifact", id: "report", artifact }] };
		const onArtifactOpen = vi.fn();
		const onArtifactDownload = vi.fn();
		const wrapper = mount(Chat, {
			props: { messages: [message], variant: "workspace", onArtifactOpen, onArtifactDownload },
			slots: { sender: () => null },
		});
		expect(wrapper.findAll(`button[aria-label="打开 ${filename}"]`)).toHaveLength(1);
		const name = wrapper.get(`[title="${filename}"]`);
		expect(name.text()).toBe(filename);
		expect(name.element.lastElementChild?.textContent).toBe(".xlsx");
		await name.trigger("click");
		expect(onArtifactOpen).toHaveBeenCalledWith("report", artifact.content_type);
		expect(onArtifactDownload).not.toHaveBeenCalled();
		await wrapper.get(`button[aria-label="下载 ${filename}"]`).trigger("click");
		expect(onArtifactDownload).toHaveBeenCalledWith("report");
		expect(onArtifactOpen).toHaveBeenCalledTimes(1);
		wrapper.unmount();
	});

	it("主消息自定义产物插槽时，子任务仍可按文件 ID 预览和下载", async () => {
		const multiAgent: ChatMultiAgent = {
			selectedThreadId: null,
			threads: [
				{
					id: "thread",
					name: "研究员",
					status: "idle",
					messages: [
						{
							...answer,
							id: "sub",
							parts: [
								{
									type: "artifact",
									id: "sub-artifact",
									artifact: { file_id: "child", filename: "child.html", content_type: "text/html" },
								},
							],
						},
					],
					loading: false,
					error: null,
					nextPageToken: null,
					historyAvailable: true,
					loaded: true,
				},
			],
			loading: false,
			error: null,
			selectThread: () => undefined,
			refreshThreads: async () => undefined,
			loadThreadEvents: async () => undefined,
		};
		const messages: ChatMessage[] = [
			{ ...answer, parts: [...answer.parts, { type: "sub-agent", id: "sub-agent", threadId: "thread" }] },
		];
		const onArtifactOpen = vi.fn();
		const onArtifactDownload = vi.fn();
		const wrapper = mount(Chat, {
			props: { messages, variant: "workspace", multiAgent, onArtifactOpen, onArtifactDownload },
			slots: { sender: () => null, artifact: () => "自定义产物" },
		});
		expect(wrapper.text()).toContain("自定义产物");
		expect(wrapper.text()).not.toContain("main.txt");
		await wrapper.get("details summary").trigger("click");
		const open = wrapper.get("details button");
		expect(open.text()).toBe("child.html");
		await open.trigger("click");
		await wrapper.get('details button[aria-label="child.html"]').trigger("click");
		expect(onArtifactOpen).toHaveBeenCalledWith("child", "text/html");
		expect(onArtifactDownload).toHaveBeenCalledWith("child");
		wrapper.unmount();
	});
});
