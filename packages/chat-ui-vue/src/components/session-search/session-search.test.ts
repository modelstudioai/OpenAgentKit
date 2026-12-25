// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { SessionSearchDialog, type SessionSearchItem } from "./index.ts";

const ITEMS: SessionSearchItem[] = [
	{ id: "s1", title: "修复登录页", meta: "前端助手", date: "2026-11-20" },
	{ id: "s2", title: "排查构建失败", meta: "infra", date: "2026-11-21" },
];

// reka 弹层经 Teleport 异步挂到 body：受控 open + attachTo，轮询到弹窗出现后再以 document 为准断言。
const mounted: VueWrapper[] = [];
async function mountDialog(overrides: Record<string, unknown> = {}, empty?: string) {
	const wrapper = mount(SessionSearchDialog, {
		props: { open: true, query: "", items: ITEMS, ...overrides },
		attachTo: document.body,
		slots: empty ? { empty: () => empty } : undefined,
	});
	mounted.push(wrapper);
	for (let i = 0; i < 40; i++) {
		await flushPromises();
		await nextTick();
		if (document.querySelector('[data-testid="session-search-dialog"]')) return wrapper;
	}
	return wrapper;
}

afterEach(() => {
	while (mounted.length) mounted.pop()?.unmount();
	document.body.innerHTML = "";
});

// jsdom 未实现滚动 API：activedescendant 跟随会滚动到可视区，补空桩。
Element.prototype.scrollIntoView ??= () => {};

const input = () => document.querySelector<HTMLInputElement>('[data-testid="session-search-input"]');
const row = (id: string) => document.querySelector<HTMLElement>(`[id$="-opt-${id}"]`);

describe("SessionSearchDialog（Vue）", () => {
	it("分页失败仍能选中已有结果，单行摘要可展开，重试不关闭搜索弹窗", async () => {
		const wrapper = await mountDialog({ query: "登录", error: "搜索会话失败，请重试。", hasMore: true });
		const alert = document.querySelector<HTMLElement>('[role="alert"]');
		const details = alert?.querySelector("details");
		expect(row("s1")?.getAttribute("aria-selected")).toBe("true");
		expect(document.querySelector('[data-testid="session-search-load-more"]')).toBeNull();
		expect(alert?.querySelector("summary")?.textContent).toBe("加载失败");
		expect(details?.open).toBe(false);
		alert?.querySelector("summary")?.click();
		expect(details?.open).toBe(true);
		expect(details?.querySelector("p")?.textContent).toBe("搜索会话失败，请重试。");
		alert?.querySelector("button")?.click();
		expect(wrapper.emitted("retry")).toHaveLength(1);
		expect(wrapper.emitted("update:open")).toBeUndefined();
	});

	// 弹窗语义与结构：标题只读屏幕、检索框 combobox 接 listbox、行 44px 三列随业务映射注入。
	it("打开时渲染检索框、kbd 提示与结果行，首行选中", async () => {
		const wrapper = await mountDialog();
		expect(document.querySelector('[data-testid="session-search-dialog"]')).not.toBeNull();
		// 卡片必须嵌在 z-50 遮罩元素内部：做成遮罩的兄弟节点会被 fixed 遮罩盖住；
		// jsdom 不做绘制，只能用这层结构关系钉住回归（2026-11-26 遮罩盖卡事故）。
		const dialog = document.querySelector<HTMLElement>('[data-testid="session-search-dialog"]');
		expect(dialog?.parentElement?.className).toContain("z-50");
		expect(document.body.textContent).toContain("搜索任务");
		expect(document.body.textContent).toContain("所有任务");
		expect(document.body.textContent).toContain("选择");
		expect(document.body.textContent).toContain("打开");
		expect(document.body.textContent).toContain("2 个");
		expect(row("s1")?.textContent).toContain("修复登录页");
		expect(row("s1")?.textContent).toContain("前端助手");
		expect(row("s1")?.textContent).toContain("2026-11-20");
		expect(row("s1")?.getAttribute("aria-selected")).toBe("true");
		expect(input()?.getAttribute("role")).toBe("combobox");
		expect(input()?.getAttribute("aria-activedescendant")).toContain("-opt-s1");
		expect(wrapper.emitted("select")).toBeUndefined();
	});

	// 键盘约定：↑↓ 移动 activedescendant，Enter 确认并自行关闭，选择回传完整条目。
	it("ArrowDown 移动选中行，Enter 确认并关闭弹窗", async () => {
		const wrapper = await mountDialog();
		await input()?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
		await flushPromises();
		await nextTick();
		expect(row("s2")?.getAttribute("aria-selected")).toBe("true");
		expect(input()?.getAttribute("aria-activedescendant")).toContain("-opt-s2");
		await input()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		await flushPromises();
		await nextTick();
		expect(wrapper.emitted("select")?.[0]).toEqual([ITEMS[1]]);
		expect(wrapper.emitted("update:open")?.at(-1)).toEqual([false]);
	});

	it("点击行确认选择", async () => {
		const wrapper = await mountDialog();
		await row("s2")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		await flushPromises();
		await nextTick();
		expect(wrapper.emitted("select")?.[0]).toEqual([ITEMS[1]]);
		expect(wrapper.emitted("update:open")?.at(-1)).toEqual([false]);
	});

	// 状态文案：检索中与无匹配互斥，空查询不出「没有匹配」。
	it("空查询不提示无匹配，有查询无结果与检索中各自展示", async () => {
		await mountDialog({ items: [], query: "" });
		expect(document.body.textContent).toContain("暂无最近会话");
		expect(document.body.textContent).not.toContain("没有匹配的会话");
		mounted.pop()?.unmount();
		document.body.innerHTML = "";
		await mountDialog({ items: [], query: "登录" });
		expect(document.body.textContent).toContain("没有匹配的会话");
		mounted.pop()?.unmount();
		document.body.innerHTML = "";
		await mountDialog({ items: [], query: "登录", loading: true });
		expect(document.body.textContent).toContain("正在搜索…");
	});

	it("空查询支持空态插槽，加载中保留可见行并阻止选中旧结果", async () => {
		const wrapper = await mountDialog({ items: [] }, "从左侧新建会话");
		expect(document.body.textContent).toContain("从左侧新建会话");
		await wrapper.setProps({ items: ITEMS, loading: true });
		expect(document.querySelector('[data-testid="session-search-loading"] svg')).not.toBeNull();
		expect(row("s1")?.textContent).toContain(ITEMS[0]?.title);
		input()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		expect(wrapper.emitted("select")).toBeUndefined();
	});
});
