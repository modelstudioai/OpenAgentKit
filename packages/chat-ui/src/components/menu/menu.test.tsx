// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import {
	Menu,
	MenuContent,
	MenuItem,
	MenuLabel,
	MenuSub,
	MenuSubContent,
	MenuSubTrigger,
	MenuTrigger,
} from "./index.tsx";

// jsdom 未实现 ResizeObserver：Radix Popper 量宽依赖，补空桩避免弹层 effect 抛错。
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function trigger(open?: boolean) {
	return renderToStaticMarkup(
		<Menu open={open}>
			<MenuTrigger asChild>
				<button type="button">附件</button>
			</MenuTrigger>
			<MenuContent>
				<MenuItem onSelect={() => {}}>上传图片</MenuItem>
			</MenuContent>
		</Menu>,
	);
}

const roots: Root[] = [];
// 异步 act：Radix 弹层的状态更新经微任务排队，同步 act 会漏刷并触发 act 告警。
async function mount(children: ReactNode) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	await act(async () => {
		root.render(
			<Menu open>
				<MenuContent>{children}</MenuContent>
			</Menu>,
		);
	});
}

afterEach(async () => {
	await act(async () => {
		while (roots.length) roots.pop()?.unmount();
	});
	document.body.innerHTML = "";
});

describe("Menu", () => {
	// 菜单语义由 Radix 在触发器上声明（haspopup/expanded），键盘与焦点管理同源。
	it("触发器带 menu 语义，关闭态不出菜单项", () => {
		const html = trigger();
		expect(html).toContain('aria-haspopup="menu"');
		expect(html).toContain('aria-expanded="false"');
		expect(html).toContain("附件");
		expect(html).not.toContain("上传图片");
	});

	// 弹层经 Portal 只在客户端渲染，SSR 恒不出现内容；受控 open 只反映在触发器状态。
	it("受控展开时 aria-expanded 翻转，弹层内容不出现在 SSR 输出", () => {
		const html = trigger(true);
		expect(html).toContain('aria-expanded="true"');
		expect(html).not.toContain("上传图片");
	});

	// 四段 anatomy 与 Vue 版一致：icon / 主文案 / 弱化 description / trailing。
	it("四段 anatomy：icon / 主文案 / 弱化 description / trailing", async () => {
		await mount(
			<MenuItem
				icon={<span data-icon="" />}
				description="每当用户请求查询或处理审批单据时…"
				trailing={<span data-trailing="" />}
				onSelect={() => undefined}
			>
				技能
			</MenuItem>,
		);
		const html = document.body.innerHTML;
		expect(html).toContain("技能");
		expect(html).toContain("每当用户请求查询或处理审批单据时…");
		expect(html).toContain("data-icon");
		expect(html).toContain("data-trailing");
		expect(html).not.toContain("menuitemcheckbox");
		expect(html).not.toContain("M20 6 9 17l-5-5");
	});

	// 扁平 children（图标+文案）铺进水平行：svg 经 preflight 是 block，包进竖排容器会把图标折到文案上方。
	it("description 缺省时 children 铺进水平行，传入时主文案与说明竖排", async () => {
		await mount([
			<MenuItem key="f" onSelect={() => undefined}>
				<svg data-flat-icon="" />
				<span>重命名</span>
			</MenuItem>,
			<MenuItem key="d" description="弱化说明" onSelect={() => undefined}>
				归档
			</MenuItem>,
		]);
		const flat = document.querySelector("[data-flat-icon]")?.parentElement;
		expect(flat?.className).toContain("flex-1");
		expect(flat?.className).toContain("items-center");
		expect(flat?.className).not.toContain("flex-col");
		const labelParent = Array.from(document.querySelectorAll("span")).find(
			(el) => el.className.includes("truncate") && el.textContent === "归档",
		)?.parentElement;
		expect(labelParent?.className).toContain("flex-col");
	});

	// active 传入即升级 menuitemcheckbox：aria-checked 跟随，true 行渲染 accent 选中勾并输出 data-active。
	it("active 行升级 menuitemcheckbox + aria-checked，缺省渲染 accent 选中勾并输出 data-active", async () => {
		await mount([
			<MenuItem key="a" active onSelect={() => undefined}>
				BPMS 审批
			</MenuItem>,
			<MenuItem key="b" active={false} onSelect={() => undefined}>
				报表生成
			</MenuItem>,
		]);
		const html = document.body.innerHTML;
		expect(html.match(/role="menuitemcheckbox"/g)).toHaveLength(2);
		expect(html).toContain('data-active=""');
		expect(html).toContain('aria-checked="true"');
		expect(html).toContain('aria-checked="false"');
		expect(html).toContain("M20 6 9 17l-5-5");
	});

	// trailing 接管右侧区：active 时不再渲染内置勾。
	it("trailing 接管右侧区：active 时不再渲染内置勾", async () => {
		await mount(
			<MenuItem active trailing={<span data-trailing="" />} onSelect={() => undefined}>
				连接器
			</MenuItem>,
		);
		const html = document.body.innerHTML;
		expect(html).toContain("data-trailing");
		expect(html).not.toContain("M20 6 9 17l-5-5");
	});

	// SubTrigger 缺省渲染 chevron-right，trailing 可接管；MenuLabel 渲染分组标题。
	it("SubTrigger 缺省渲染 chevron-right，trailing 可接管；MenuLabel 渲染分组标题", async () => {
		await mount([
			<MenuLabel key="l">选择知识库</MenuLabel>,
			<MenuSub key="s1">
				<MenuSubTrigger>技能</MenuSubTrigger>
				<MenuSubContent>
					<MenuItem onSelect={() => undefined}>BPMS 审批</MenuItem>
				</MenuSubContent>
			</MenuSub>,
			<MenuSub key="s2">
				<MenuSubTrigger trailing={<span data-trailing="" />}>连接器</MenuSubTrigger>
				<MenuSubContent />
			</MenuSub>,
		]);
		const html = document.body.innerHTML;
		expect(html).toContain("选择知识库");
		expect(html).toContain("m9 18 6-6-6-6");
		expect(html).toContain("data-trailing");
		expect(html.match(/m9 18 6-6-6-6/g)).toHaveLength(1);
	});
});
