// @vitest-environment jsdom
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { Switch } from "./index.ts";

describe("Switch（Vue）", () => {
	it("role=switch + aria-checked，滑块随选中位移", () => {
		const wrapper = mount(Switch, { props: { checked: true, ariaLabel: "联网搜索" } });
		expect(wrapper.attributes("role")).toBe("switch");
		expect(wrapper.attributes("aria-checked")).toBe("true");
		expect(wrapper.attributes("aria-label")).toBe("联网搜索");
		expect(wrapper.html().match(/data-checked/g)).toHaveLength(2);
	});

	it("点击回传 update:checked 翻转值", async () => {
		const onChange = vi.fn();
		const wrapper = mount(Switch, { props: { checked: false, "onUpdate:checked": onChange } });
		await wrapper.trigger("click");
		expect(onChange).toHaveBeenCalledWith(true);
	});

	it("未选中不出 data-checked，disabled 不回传", async () => {
		const onChange = vi.fn();
		const wrapper = mount(Switch, { props: { disabled: true, "onUpdate:checked": onChange } });
		expect(wrapper.html()).not.toContain("data-checked");
		await wrapper.trigger("click");
		expect(onChange).not.toHaveBeenCalled();
	});
});
