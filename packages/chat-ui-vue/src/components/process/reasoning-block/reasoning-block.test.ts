// @vitest-environment jsdom
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { CircleCheckFilledIcon, XIcon } from "../../icons/index.ts";
import { ProcessSpinner } from "../step/index.ts";
import { ReasoningBlock } from "./index.ts";

describe("ReasoningBlock（Vue）", () => {
	it("等待首段和已有正文时默认展开，手动收起后增量及完成状态不抢回展开权", async () => {
		const wrapper = mount(ReasoningBlock, { props: { text: "", status: "streaming" } });
		const details = wrapper.get<HTMLDetailsElement>('details[aria-label="思考过程"]');
		expect(details.element.open).toBe(true);
		expect(wrapper.findComponent(ProcessSpinner).exists()).toBe(true);
		await wrapper.setProps({ text: "先确认**记录**" });
		expect(wrapper.get("strong").text()).toBe("记录");
		expect(wrapper.get("summary").text()).not.toContain("先确认");
		details.element.open = false;
		await wrapper.setProps({ text: "先确认**记录**\n\n## 第二步\n再核对时间" });
		expect(details.element.open).toBe(false);
		await wrapper.setProps({ status: "done" });
		expect(details.element.open).toBe(false);
		expect(wrapper.findComponent(ProcessSpinner).exists()).toBe(false);
		expect(wrapper.findComponent(CircleCheckFilledIcon).exists()).toBe(true);
		expect(wrapper.get("h2").text()).toBe("第二步");
	});

	it("空历史默认收起，已有内容的失败和中断状态可读且不显示完成标记", async () => {
		const wrapper = mount(ReasoningBlock, { props: { text: "", status: "done" } });
		const details = wrapper.get<HTMLDetailsElement>("details");
		expect(details.element.open).toBe(false);
		await wrapper.setProps({ status: "failed", text: "未完成的**检查**" });
		expect(details.element.open).toBe(true);
		expect(wrapper.get("summary").text()).toBe("思考失败");
		expect(wrapper.findComponent(XIcon).exists()).toBe(true);
		await wrapper.setProps({ status: "interrupted" });
		expect(wrapper.get("summary").text()).toBe("已中断");
		expect(wrapper.findComponent(CircleCheckFilledIcon).exists()).toBe(false);
		expect(wrapper.findComponent(XIcon).exists()).toBe(false);
		expect(wrapper.get("strong").text()).toBe("检查");
	});
});
