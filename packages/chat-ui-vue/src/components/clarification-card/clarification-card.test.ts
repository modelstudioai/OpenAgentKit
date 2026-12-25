import type { ClarificationCall } from "@openagentkit/sdk/protocol";
import { flushPromises, mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import ClarificationCard from "./index.vue";

it("提交失败后保留回答，跳过整组不重复提交表单", async () => {
	const call: ClarificationCall = {
		request_event_id: "request",
		call_id: "call",
		questions: [{ id: "date", type: "text", prompt: "交付日期" }],
	};
	const onResponse = vi.fn(async () => undefined).mockRejectedValueOnce(new Error("timeout"));
	const wrapper = mount(ClarificationCard, { props: { call, onResponse }, attachTo: document.body });
	try {
		const answer = wrapper.get<HTMLTextAreaElement>('textarea[name="text-date"]');
		await answer.setValue("周三");
		await wrapper.get('button[type="submit"]').trigger("click");
		await flushPromises();
		expect(wrapper.get('[role="alert"]').text()).toContain("未能确认");
		expect(answer.element.value).toBe("周三");
		expect(onResponse).toHaveBeenCalledWith(
			expect.objectContaining({ status: "submitted", answers: [{ questionId: "date", text: "周三" }] }),
		);
		await wrapper.get('button[type="button"]').trigger("click");
		expect(onResponse).toHaveBeenCalledTimes(2);
		expect(onResponse).toHaveBeenLastCalledWith(expect.objectContaining({ status: "skipped", answers: [] }));
		expect(wrapper.findAll("button:disabled")).toHaveLength(2);
	} finally {
		wrapper.unmount();
	}
});
