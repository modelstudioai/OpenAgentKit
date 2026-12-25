import type { ChatMessage } from "@openagentkit/sdk/messages";
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { Chat } from "../chat/index.ts";
import { ProcessingIndicator } from "../processing-indicator/index.ts";
import { MessageList, rowOffsets, windowSlice } from "./index.ts";

const message = (id: string): ChatMessage => ({ id, role: "user", status: "done", parts: [] });

it("发送中只提示一次，等待首帧和空助手占位均使用生成指示", async () => {
	const user: ChatMessage = { ...message("question"), status: "pending", parts: [{ type: "text", text: "问题" }] };
	const wrapper = mount(Chat, {
		props: { messages: [user], sending: true, variant: "workspace" },
		slots: { sender: () => null },
	});
	expect(wrapper.get("section").text()).toBe("问题发送中…");
	expect(wrapper.getComponent(ProcessingIndicator).text()).toBe("发送中…");
	await wrapper.setProps({ sending: false, turnRunning: true });
	expect(wrapper.get("section").text()).toBe("问题生成中…");
	await wrapper.setProps({ messages: [user, { id: "answer", role: "assistant", status: "pending", parts: [] }] });
	expect(wrapper.get("section").text()).toBe("问题生成中…");
	expect(wrapper.findAllComponents(ProcessingIndicator)).toHaveLength(1);
	wrapper.unmount();
});

describe("MessageList 自动跟随", () => {
	it("暂停跟随时增量内容显示回底按钮并留在阅读位置", async () => {
		const wrapper = mount(MessageList, { props: { autoScroll: false, messages: [message("first")] } });
		const viewport = wrapper.get("section").element;
		let height = 300;
		Object.defineProperties(viewport, { scrollHeight: { get: () => height }, clientHeight: { value: 300 } });
		const backToBottom = () => wrapper.find('button[aria-label="回到底部"]');

		expect(backToBottom().exists()).toBe(false);
		height = 600;
		await wrapper.setProps({ messages: [message("first"), message("second")] });
		expect(viewport.scrollTop).toBe(0);
		expect(backToBottom().exists()).toBe(true);
		wrapper.unmount();
	});
	it("同会话上翻后仍能收到流式正文，切换会话才恢复贴底", async () => {
		const answer = (text: string): ChatMessage => ({
			id: "reply",
			role: "assistant",
			status: "streaming",
			parts: [{ type: "text", id: "body", text }],
		});
		const wrapper = mount(MessageList, { props: { scrollKey: "first", messages: [answer("初稿")] } });
		const list = wrapper.get("section");
		const viewport = list.element;
		Object.defineProperties(viewport, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
		viewport.scrollTop = 100;
		await list.trigger("scroll");

		await wrapper.setProps({ messages: [answer("初稿更新")] });
		expect(list.text()).toContain("初稿更新");
		expect(viewport.scrollTop).toBe(100);
		await wrapper.setProps({ scrollKey: "second", messages: [answer("新会话")] });
		expect(viewport.scrollTop).toBeGreaterThanOrEqual(viewport.scrollHeight - viewport.clientHeight);
		wrapper.unmount();
	});
});

describe("MessageList 虚拟窗口", () => {
	it("行顶偏移按实测行高与 gap 累加", () => {
		const messages = [message("a"), message("b"), message("c")];
		const heights = new Map([
			["a", 100],
			["b", 200],
		]);
		expect(rowOffsets(messages, heights, 10)).toEqual([0, 110, 320, 490]);
	});

	it("窗口覆盖视口并带上下 overscan", () => {
		const offsets = Array.from({ length: 41 }, (_, index) => index * 100);
		const slice = windowSlice(offsets, 1000, 600);
		expect(slice.start).toBe(4);
		expect(slice.end).toBeGreaterThanOrEqual(16);
	});

	it("空列表返回空窗口", () => {
		expect(windowSlice([0], 0, 600)).toEqual({ start: 0, end: 0 });
	});
});
