/** @vitest-environment jsdom */
import type { PlazaEntry } from "@openagentkit/sdk/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlazaCard, relativeUsedLabel } from "../plaza/index.ts";
import plazaCardStrings from "./strings.ts";

const ALL_ON = { streaming: true, fileUpload: true, artifacts: true, threads: true, reasoning: true };

const base: PlazaEntry = {
	slug: "a1",
	display_name: "测试 Agent",
	suggested_prompts: [],
	capabilities: ALL_ON,
	category: "general",
	featured: false,
	stats: { mine: false, turns_30d: 3 },
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.unstubAllGlobals();
});

describe("广场卡片", () => {
	// 卡片是广场唯一的可点击入口：全字段渲染时各信息区必须可见，缺失字段不能把相邻区块挤没。
	it("完整字段：精选/分类/我的、描述、类型能力摘要与开始体验入口齐全", () => {
		const html = renderToStaticMarkup(
			<PlazaCard
				entry={{
					...base,
					description: "帮你看数据",
					suggested_prompts: ["怎么导入表格", "其他问题"],
					featured: true,
					stats: { mine: true, turns_30d: 3, last_used_at: new Date().toISOString() },
				}}
				onOpen={() => {}}
			/>,
		);
		expect(html).toContain("精选");
		expect(html).toContain("通用");
		expect(html).toContain("我的");
		expect(html).toContain("帮你看数据");
		for (const label of ["流式输出", "文件上传", "产物", "多会话", "深度思考"]) {
			expect(html).toContain(label);
		}
		// 类型与能力收拢成单行，悬停时用 title 展示完整清单。
		expect(html).toContain('title="流式输出 · 文件上传 · 产物 · 多会话 · 深度思考"');
		expect(html).toContain("开始体验");
		// 用量统计已从卡片移除。
		expect(html).not.toContain("近 30 天");
		expect(html).not.toContain("使用过");
		expect(html).not.toContain("试试问");
	});

	// 描述/开场白/推荐问法/last_used_at 都是可选：全缺时只留占位描述，能力行按 capabilities 逐项过滤。
	it("最小字段：占位描述、无试试问、能力只渲染开启项", () => {
		const html = renderToStaticMarkup(
			<PlazaCard entry={{ ...base, capabilities: { ...ALL_ON, reasoning: false } }} onOpen={() => {}} />,
		);
		expect(html).toContain("暂无描述");
		expect(html).not.toContain("试试问");
		expect(html).not.toContain("精选");
		expect(html).not.toContain("我的");
		expect(html).not.toContain("深度思考");
		expect(html).toContain("流式输出");
		expect(html).not.toContain("使用过");
	});

	// 描述缺失时回退开场白，避免新上架条目只有「暂无描述」。
	it("描述缺失时回退展示开场白", () => {
		const html = renderToStaticMarkup(<PlazaCard entry={{ ...base, opening_remarks: "你好呀" }} onOpen={() => {}} />);
		expect(html).toContain("你好呀");
		expect(html).not.toContain("暂无描述");
	});

	// 图标按分类稳定映射：同类同图、异类异图，且不因条目自带 icon 而退化成统一占位。
	it("卡片图标按分类取对应图片", () => {
		const iconOf = (category: PlazaEntry["category"], icon?: string) => {
			const html = renderToStaticMarkup(<PlazaCard entry={{ ...base, category, icon }} onOpen={() => {}} />);
			return html.match(/<img src="([^"]+)"/)?.[1];
		};
		const general = iconOf("general");
		expect(general).toBe(
			"https://img.alicdn.com/imgextra/i1/O1CN01Gs21t41Eg5f2h8Qwm_!!6000000000380-2-tps-160-160.png",
		);
		expect(iconOf("other")).toBe(
			"https://img.alicdn.com/imgextra/i2/O1CN01qAYn5Q1lYeYAP6R5M_!!6000000004831-2-tps-160-160.png",
		);
		for (const category of ["general", "writing", "coding", "data", "other"] as const) {
			expect(iconOf(category)).toBeTruthy();
		}
		expect(
			new Set(["general", "writing", "coding", "data", "other"].map((c) => iconOf(c as PlazaEntry["category"]))).size,
		).toBe(5);
		// 分类图标优先于条目自带 icon。
		expect(iconOf("coding", "https://example.test/custom.png")).toBe(iconOf("coding"));
	});
});

describe("整卡交互", () => {
	// 点击卡片任意位置与点击浮出的按钮都走同一次 onOpen，不能重复打开。
	it("卡片本体与开始体验按钮各触发一次 onOpen", async () => {
		const onOpen = vi.fn();
		await act(async () => root.render(<PlazaCard entry={{ ...base, description: "帮你看数据" }} onOpen={onOpen} />));
		const card = container.firstElementChild as HTMLElement;
		await act(async () => card.click());
		expect(onOpen).toHaveBeenCalledTimes(1);
		expect(onOpen).toHaveBeenCalledWith("a1");

		const button = container.querySelector("button");
		expect(button?.textContent).toContain("开始体验");
		await act(async () => button?.click());
		expect(onOpen).toHaveBeenCalledTimes(2);
	});
});

describe("relativeUsedLabel", () => {
	// now 注入后用本地构造日期，断言与时区无关。
	it("按本地日历日差给出今天/昨天/N 天前", () => {
		const now = new Date(2026, 10, 2, 12, 0, 0);
		const strings = plazaCardStrings["zh-CN"];
		expect(relativeUsedLabel(new Date(2026, 10, 2, 0, 30).toISOString(), strings, now)).toBe("今天使用过");
		expect(relativeUsedLabel(new Date(2026, 10, 1, 20, 0).toISOString(), strings, now)).toBe("昨天使用过");
		expect(relativeUsedLabel(new Date(2026, 9, 30, 3, 0).toISOString(), strings, now)).toBe("3 天前使用过");
	});
});
