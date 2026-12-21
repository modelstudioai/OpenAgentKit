// @vitest-environment jsdom
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { h } from "vue";
import { PillButton } from "./index.ts";

describe("PillButton（Vue）", () => {
	it("32px 胶囊：icon + 主文案 + 缺省 chevron-down", () => {
		const wrapper = mount(PillButton, {
			slots: { icon: () => h("span", { "data-icon": "" }), default: () => "知识库" },
		});
		expect(wrapper.text()).toContain("知识库");
		expect(wrapper.html()).toContain("data-icon");
		expect(wrapper.html()).toContain("m6 9 6 6 6-6");
	});

	it("trailing 接管右侧插槽（已选计数），不再渲染内置 chevron", () => {
		const wrapper = mount(PillButton, {
			slots: { default: () => "知识库", trailing: () => h("span", { "data-count": "" }, "3") },
		});
		expect(wrapper.html()).toContain("data-count");
		expect(wrapper.html()).not.toContain("m6 9 6 6 6-6");
	});

	it("chevron=false 时既无 trailing 也无指示", () => {
		const wrapper = mount(PillButton, { props: { chevron: false }, slots: { default: () => "发送" } });
		expect(wrapper.html()).not.toContain("m6 9 6 6 6-6");
	});
});
