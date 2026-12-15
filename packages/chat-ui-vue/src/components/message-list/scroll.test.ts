// @vitest-environment jsdom
import type { ChatMessage } from "@openagentkit/sdk/messages";
import { mount } from "@vue/test-utils";
import { expect, it } from "vitest";
import { nextTick } from "vue";
import { MessageList } from "./index.ts";

const message = (id: string): ChatMessage => ({ id, role: "user", status: "done", parts: [] });

it("上翻后同一会话补拉与替换快照不跳底，切换会话恢复跟随", async () => {
	const wrapper = mount(MessageList, { props: { messages: [message("a")], scrollKey: "s1" } });
	try {
		const section = wrapper.get("section");
		const viewport = section.element;
		Object.defineProperties(viewport, {
			clientHeight: { value: 300 },
			scrollHeight: { value: 1200 },
		});
		viewport.scrollTop = 100;
		await section.trigger("scroll");
		await wrapper.setProps({ messages: [message("a"), message("b")] });
		await nextTick();
		expect(viewport.scrollTop).toBe(100);
		await wrapper.setProps({ messages: [message("a"), message("b")] });
		await nextTick();
		expect(viewport.scrollTop).toBe(100);

		await wrapper.setProps({ scrollKey: "s2", messages: [message("c")] });
		await nextTick();
		expect(viewport.scrollTop).toBe(viewport.scrollHeight);
	} finally {
		wrapper.unmount();
	}
});
