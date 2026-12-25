// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionSearchDialog, type SessionSearchItem } from "./index.tsx";

// jsdom 未实现滚动 API：activedescendant 跟随会滚动到可视区，补空桩。
(Element.prototype as { scrollIntoView?: () => void }).scrollIntoView ??= () => {};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ITEMS: SessionSearchItem[] = [
	{ id: "s1", title: "修复登录页", meta: "前端助手", date: "2026-11-20" },
	{ id: "s2", title: "排查构建失败", meta: "infra", date: "2026-11-21" },
];

const roots: Root[] = [];
async function mount(overrides: Partial<Parameters<typeof SessionSearchDialog>[0]> = {}) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	const props = {
		open: true,
		onOpenChange: vi.fn(),
		query: "",
		onQueryChange: vi.fn(),
		items: ITEMS,
		onSelect: vi.fn(),
		...overrides,
	};
	await act(async () => {
		root.render(<SessionSearchDialog {...props} />);
	});
	return props;
}
afterEach(async () => {
	await act(async () => {
		while (roots.length) roots.pop()?.unmount();
	});
	document.body.innerHTML = "";
});

const input = () => document.querySelector<HTMLInputElement>('[data-testid="session-search-input"]');
const row = (id: string) => document.getElementById(`:r1:-opt-${id}`) ?? document.querySelector(`[id$="-opt-${id}"]`);

describe("SessionSearchDialog（React）", () => {
	// 弹窗语义与结构：标题只读屏幕、检索框 combobox 接 listbox、行 44px 三列随业务映射注入。
	it("打开时渲染检索框、kbd 提示与结果行，首行选中", async () => {
		const html = () => document.body.textContent ?? "";
		await mount();
		expect(document.querySelector('[data-testid="session-search-dialog"]')).not.toBeNull();
		// 卡片必须嵌在 z-50 遮罩元素内部：做成遮罩的兄弟节点会被 fixed 遮罩盖住；
		// jsdom 不做绘制，只能用这层结构关系钉住回归（2026-11-26 遮罩盖卡事故）。
		const dialog = document.querySelector<HTMLElement>('[data-testid="session-search-dialog"]');
		expect(dialog?.parentElement?.className).toContain("z-50");
		expect(html()).toContain("搜索任务");
		expect(html()).toContain("所有任务");
		expect(html()).toContain("选择");
		expect(html()).toContain("打开");
		expect(html()).toContain("2 个");
		expect(row("s1")?.textContent).toContain("修复登录页");
		expect(row("s1")?.textContent).toContain("前端助手");
		expect(row("s1")?.textContent).toContain("2026-11-20");
		expect(row("s1")?.getAttribute("aria-selected")).toBe("true");
		expect(input()?.getAttribute("role")).toBe("combobox");
		expect(input()?.getAttribute("aria-activedescendant")).toContain("-opt-s1");
	});

	// 键盘约定：↑↓ 移动 activedescendant，Enter 确认并自行关闭，选择回传完整条目。
	it("ArrowDown 移动选中行，Enter 确认并关闭弹窗", async () => {
		const props = await mount();
		await act(async () => {
			input()?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
		});
		expect(row("s2")?.getAttribute("aria-selected")).toBe("true");
		expect(input()?.getAttribute("aria-activedescendant")).toContain("-opt-s2");
		await act(async () => {
			input()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		expect(props.onSelect).toHaveBeenCalledWith(ITEMS[1]);
		expect(props.onOpenChange).toHaveBeenCalledWith(false);
	});

	it("点击行确认选择", async () => {
		const props = await mount();
		await act(async () => {
			row("s2")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(props.onSelect).toHaveBeenCalledWith(ITEMS[1]);
		expect(props.onOpenChange).toHaveBeenCalledWith(false);
	});

	// 状态文案：检索中与无匹配互斥，空查询不出「没有匹配」。
	it("空查询不提示无匹配，有查询无结果与检索中各自展示", async () => {
		await mount({ items: [], query: "" });
		expect(document.body.textContent).toContain("暂无最近会话");
		expect(document.body.textContent).not.toContain("没有匹配的会话");
		await mount({ items: [], query: "登录" });
		expect(document.body.textContent).toContain("没有匹配的会话");
		await mount({ items: [], query: "登录", loading: true });
		expect(document.querySelector('[data-testid="session-search-loading"]')).not.toBeNull();
		expect(document.body.textContent).not.toContain("正在搜索…");
	});

	// 无结果时可由调用方接管空态（带插图的空态由业务侧提供），缺省仍落 strings.empty。
	it("传入 emptyContent 时替换默认无匹配文案", async () => {
		await mount({
			items: [],
			query: "登录",
			emptyContent: <div data-testid="custom-empty">自定义空态</div>,
		});
		expect(document.querySelector('[data-testid="custom-empty"]')).not.toBeNull();
		expect(document.body.textContent).not.toContain("没有匹配的会话");
	});

	// 没有任务可列（空查询、items 为空）时，空态同样由 emptyContent 接管。
	it("空查询无结果时也展示 emptyContent", async () => {
		await mount({
			items: [],
			query: "",
			emptyContent: <div data-testid="custom-empty">自定义空态</div>,
		});
		expect(document.querySelector('[data-testid="custom-empty"]')).not.toBeNull();
	});

	// 检索中用覆层 loading 盖在列表上，不再出「正在搜索…」文案行；自定义空态占位照常展示。
	it("有 emptyContent 时检索中展示 loading 覆层，空态占位保持", async () => {
		await mount({
			items: [],
			query: "登录",
			loading: true,
			emptyContent: <div data-testid="custom-empty">自定义空态</div>,
		});
		expect(document.querySelector('[data-testid="custom-empty"]')).not.toBeNull();
		expect(document.querySelector('[data-testid="session-search-loading"]')).not.toBeNull();
		expect(document.body.textContent).not.toContain("正在搜索…");
	});

	// 检索中不清空列表：原来的行仍在，只是被覆层 loading 盖住。
	it("检索中保留原列表并在其上覆盖 loading 遮罩", async () => {
		await mount({ items: ITEMS, query: "登录", loading: true });
		expect(document.querySelectorAll('[data-testid="session-search-item"]').length).toBe(ITEMS.length);
		expect(document.querySelector('[data-testid="session-search-loading"]')).not.toBeNull();
		expect(document.body.textContent).not.toContain("正在搜索…");
	});

	// 无结果时可由调用方接管空态（带插图的空态由业务侧提供），缺省仍落 strings.empty。
	it("传入 emptyContent 时替换默认无匹配文案", async () => {
		await mount({
			items: [],
			query: "登录",
			emptyContent: <div data-testid="custom-empty">自定义空态</div>,
		});
		expect(document.querySelector('[data-testid="custom-empty"]')).not.toBeNull();
		expect(document.body.textContent).not.toContain("没有匹配的会话");
	});

	// 没有任务可列（空查询、items 为空）时，空态同样由 emptyContent 接管。
	it("空查询无结果时也展示 emptyContent", async () => {
		await mount({
			items: [],
			query: "",
			emptyContent: <div data-testid="custom-empty">自定义空态</div>,
		});
		expect(document.querySelector('[data-testid="custom-empty"]')).not.toBeNull();
	});

	it("空查询支持定制空态，加载中保留可见行并阻止选中旧结果", async () => {
		await mount({ items: [], emptyContent: <p>从左侧新建会话</p> });
		expect(document.body.textContent).toContain("从左侧新建会话");
		const props = await mount({ query: "更新查询", loading: true });
		const dialog = Array.from(document.querySelectorAll('[data-testid="session-search-dialog"]')).at(-1);
		expect(dialog?.querySelector('[data-testid="session-search-loading"] svg')).not.toBeNull();
		expect(dialog?.querySelector('[role="option"]')?.textContent).toContain(ITEMS[0]?.title);
		await act(async () => {
			dialog?.querySelector("input")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		expect(props.onSelect).not.toHaveBeenCalled();
	});
});
