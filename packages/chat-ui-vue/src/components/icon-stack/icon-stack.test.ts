// @vitest-environment jsdom
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { h } from "vue";
import { IconStack } from "./index.ts";

const logo = (name: string) => h("span", { "data-logo": name });

describe("IconStack（Vue）", () => {
	it("默认最多 3 个条目重叠堆叠，溢出渲染 +N", () => {
		const wrapper = mount(IconStack, {
			props: { items: [logo("a"), logo("b"), logo("c"), logo("d"), logo("e")] },
		});
		const html = wrapper.html();
		expect(html).toContain('data-logo="a"');
		expect(html).toContain('data-logo="c"');
		expect(html).not.toContain('data-logo="d"');
		expect(html).toContain("+2");
	});

	it("未超上限时不出溢出计数", () => {
		const wrapper = mount(IconStack, { props: { items: [logo("a"), logo("b")] } });
		expect(wrapper.html()).toContain('data-logo="b"');
		expect(wrapper.text()).not.toContain("+");
	});

	it("max 可调", () => {
		const wrapper = mount(IconStack, { props: { items: [logo("a"), logo("b")], max: 1 } });
		expect(wrapper.html()).toContain('data-logo="a"');
		expect(wrapper.html()).not.toContain('data-logo="b"');
		expect(wrapper.text()).toContain("+1");
	});
});
