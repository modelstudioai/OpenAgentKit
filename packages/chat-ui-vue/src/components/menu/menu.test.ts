// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { defineComponent, h, nextTick, type VNode } from "vue";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSub, MenuSubContent, MenuSubTrigger } from "./index.ts";

// reka 弹层经 Teleport 异步挂到 body：受控 open + attachTo，轮询到内容出现后再以 document 为准断言。
const mounted: VueWrapper[] = [];
async function mountMenu(children: () => VNode[]) {
	const Host = defineComponent({
		setup: () => () => h(Menu, { open: true }, () => h(MenuContent, null, { default: children })),
	});
	mounted.push(mount(Host, { attachTo: document.body }));
	for (let i = 0; i < 40; i++) {
		await flushPromises();
		await nextTick();
		if (document.querySelector('[role="menu"] [data-reka-collection-item]')) return;
	}
}

afterEach(() => {
	while (mounted.length) mounted.pop()?.unmount();
	document.body.innerHTML = "";
});

describe("Menu（Vue）", () => {
	it("四段 anatomy：icon / 主文案 / 弱化 description / trailing", async () => {
		await mountMenu(() => [
			h(
				MenuItem,
				{ onSelect: () => undefined },
				{
					icon: () => [h("span", { "data-icon": "" })],
					default: () => "技能",
					description: () => "每当用户请求查询或处理审批单据时…",
					trailing: () => [h("span", { "data-trailing": "" })],
				},
			),
		]);
		const html = document.body.innerHTML;
		expect(html).toContain("技能");
		expect(html).toContain("每当用户请求查询或处理审批单据时…");
		expect(html).toContain("data-icon");
		expect(html).toContain("data-trailing");
		expect(html).not.toContain("menuitemcheckbox");
		expect(html).not.toContain("M20 6 9 17l-5-5");
	});

	// 扁平 default 插槽（图标+文案）铺进水平行：svg 经 preflight 是 block，包进竖排容器会把图标折到文案上方。
	it("description 缺省时 default 插槽铺进水平行，传入时主文案与说明竖排", async () => {
		await mountMenu(() => [
			h(
				MenuItem,
				{ onSelect: () => undefined },
				{ default: () => [h("svg", { "data-flat-icon": "" }), h("span", null, () => "重命名")] },
			),
			h(MenuItem, { onSelect: () => undefined }, { default: () => "归档", description: () => "弱化说明" }),
		]);
		const flat = document.querySelector("[data-flat-icon]")?.parentElement;
		expect(flat?.className).toContain("flex-1");
		expect(flat?.className).toContain("items-center");
		expect(flat?.className).not.toContain("flex-col");
		const labelParent = [...document.querySelectorAll("span")].find(
			(el) => el.className.includes("truncate") && el.textContent === "归档",
		)?.parentElement;
		expect(labelParent?.className).toContain("flex-col");
	});

	it("active 行升级 menuitemcheckbox + aria-checked，缺省渲染 accent 选中勾并输出 data-active", async () => {
		await mountMenu(() => [
			h(MenuItem, { active: true, onSelect: () => undefined }, () => "BPMS 审批"),
			h(MenuItem, { active: false, onSelect: () => undefined }, () => "报表生成"),
		]);
		const html = document.body.innerHTML;
		expect(html.match(/role="menuitemcheckbox"/g)).toHaveLength(2);
		expect(html).toContain('data-active=""');
		expect(html).toContain('aria-checked="true"');
		expect(html).toContain('aria-checked="false"');
		expect(html).toContain("M20 6 9 17l-5-5");
	});

	it("trailing 接管右侧插槽：active 时不再渲染内置勾", async () => {
		await mountMenu(() => [
			h(
				MenuItem,
				{ active: true, onSelect: () => undefined },
				{ default: () => "连接器", trailing: () => [h("span", { "data-trailing": "" })] },
			),
		]);
		const html = document.body.innerHTML;
		expect(html).toContain("data-trailing");
		expect(html).not.toContain("M20 6 9 17l-5-5");
	});

	it("SubTrigger 缺省渲染 chevron-right，trailing 可接管；MenuLabel 渲染分组标题", async () => {
		await mountMenu(() => [
			h(MenuLabel, null, () => "选择知识库"),
			h(MenuSub, null, {
				default: () => [
					h(MenuSubTrigger, null, () => "技能"),
					h(MenuSubContent, null, () => [h(MenuItem, { onSelect: () => undefined }, () => "BPMS 审批")]),
				],
			}),
			h(MenuSub, null, {
				default: () => [
					h(MenuSubTrigger, {}, { default: () => "连接器", trailing: () => [h("span", { "data-trailing": "" })] }),
					h(MenuSubContent),
				],
			}),
		]);
		const html = document.body.innerHTML;
		expect(html).toContain("选择知识库");
		expect(html).toContain("m9 18 6-6-6-6");
		expect(html).toContain("data-trailing");
		expect(html.match(/m9 18 6-6-6-6/g)).toHaveLength(1);
	});
});
