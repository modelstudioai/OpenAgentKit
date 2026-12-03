import type { PlazaEntry } from "@openagentkit/sdk/protocol";
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { isIconImageSource, PlazaCard, relativeUsedLabel } from "./index.ts";
import plazaCardStrings from "./strings.ts";

const ALL_ON = { streaming: true, fileUpload: true, artifacts: true, threads: true, reasoning: true };

const entryOf = (category: PlazaEntry["category"], icon?: string): PlazaEntry => ({
	slug: "a1",
	display_name: "测试 Agent",
	suggested_prompts: [],
	capabilities: ALL_ON,
	category,
	featured: false,
	stats: { mine: false, turns_30d: 0 },
	...(icon ? { icon } : {}),
});

describe("PlazaCard 纯逻辑", () => {
	it("使用时间按本地日历日差", () => {
		const now = new Date(2026, 10, 20, 12);
		expect(relativeUsedLabel("2026-11-20T08:00:00Z", plazaCardStrings["zh-CN"], now)).toBe(
			plazaCardStrings["zh-CN"].usedToday,
		);
		expect(relativeUsedLabel("2026-11-18T08:00:00Z", plazaCardStrings["zh-CN"], now)).toBe(
			plazaCardStrings["zh-CN"].usedDaysAgo.replace("{{days}}", "2"),
		);
	});

	it("图标来源判定", () => {
		expect(isIconImageSource("https://x/y.png")).toBe(true);
		expect(isIconImageSource("./icon.svg")).toBe(true);
		expect(isIconImageSource("✍️")).toBe(false);
	});

	// 与 React 版同一份分类映射：五类各自取图，分类图标优先于条目自带 icon。
	it("卡片图标按分类取对应图片", () => {
		const iconOf = (category: PlazaEntry["category"], icon?: string) =>
			mount(PlazaCard, { props: { entry: entryOf(category, icon), onOpen: () => {} } })
				.find("img")
				.attributes("src");
		expect(iconOf("general")).toBe(
			"https://img.alicdn.com/imgextra/i1/O1CN01Gs21t41Eg5f2h8Qwm_!!6000000000380-2-tps-160-160.png",
		);
		expect(iconOf("other")).toBe(
			"https://img.alicdn.com/imgextra/i2/O1CN01qAYn5Q1lYeYAP6R5M_!!6000000004831-2-tps-160-160.png",
		);
		const categories = ["general", "writing", "coding", "data", "other"] as const;
		expect(new Set(categories.map((category) => iconOf(category))).size).toBe(5);
		expect(iconOf("coding", "https://example.test/custom.png")).toBe(iconOf("coding"));
	});
});

describe("PlazaCard 渲染与交互", () => {
	// 整卡点击即开始体验；浮出的按钮复用同一动作，卡片不再展示用量统计。
	it("整卡与开始体验按钮各触发一次 onOpen，用量统计不再渲染", async () => {
		const onOpen = vi.fn();
		const wrapper = mount(PlazaCard, {
			props: {
				entry: {
					...entryOf("data"),
					description: "帮你看数据",
					suggested_prompts: ["怎么导入表格"],
					featured: true,
					stats: { mine: true, turns_30d: 3, last_used_at: new Date().toISOString() },
				},
				onOpen,
			},
		});
		expect(wrapper.text()).toContain("帮你看数据");
		expect(wrapper.text()).toContain("精选");
		expect(wrapper.text()).toContain("我的");
		expect(wrapper.text()).toContain("数据分析");
		expect(wrapper.text()).toContain("流式输出");
		expect(wrapper.find('[title="流式输出 · 文件上传 · 产物 · 多会话 · 深度思考"]').exists()).toBe(true);
		expect(wrapper.text()).not.toContain("近 30 天");
		expect(wrapper.text()).not.toContain("使用过");
		expect(wrapper.text()).not.toContain("试试问");

		await wrapper.trigger("click");
		expect(onOpen).toHaveBeenCalledTimes(1);
		expect(onOpen).toHaveBeenCalledWith("a1");

		const button = wrapper.find("button");
		expect(button.text()).toContain("开始体验");
		await button.trigger("click");
		expect(onOpen).toHaveBeenCalledTimes(2);
	});
});
