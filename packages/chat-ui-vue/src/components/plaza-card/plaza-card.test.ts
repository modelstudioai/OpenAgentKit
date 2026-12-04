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
	// 整卡是唯一入口：鼠标点击与 Enter 都触发一次 onOpen；底部展示类型与近 30 天调用次数。
	it("点击卡片与键盘 Enter 各触发一次 onOpen，底部展示类型与调用次数", async () => {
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
		expect(wrapper.text()).toContain("3");
		expect(wrapper.find('[title="近 30 天调用 3 次"]').exists()).toBe(true);
		expect(wrapper.text()).not.toContain("流式输出");
		expect(wrapper.text()).not.toContain("试试问");
		expect(wrapper.attributes("role")).toBe("button");
		expect(wrapper.attributes("aria-label")).toContain("开始体验");

		await wrapper.trigger("click");
		expect(onOpen).toHaveBeenCalledTimes(1);
		expect(onOpen).toHaveBeenCalledWith("a1");

		await wrapper.trigger("keydown", { key: "Enter" });
		expect(onOpen).toHaveBeenCalledTimes(2);
	});

	// 千位以上按 k 缩写，与 React 版同一口径。
	it("调用次数千位缩写", () => {
		const wrapper = mount(PlazaCard, {
			props: { entry: { ...entryOf("general"), stats: { mine: false, turns_30d: 1200 } }, onOpen: () => {} },
		});
		expect(wrapper.text()).toContain("1.2k");
		expect(wrapper.find('[title="近 30 天调用 1.2k 次"]').exists()).toBe(true);
	});

	// 精选大卡：背景图按 coverIndex 取（4 张循环），信息面板保留描述/分类/调用次数。
	it("精选大卡按 coverIndex 取背景图", () => {
		const coverOf = (coverIndex: number) => {
			const wrapper = mount(PlazaCard, {
				props: {
					entry: { ...entryOf("general"), description: "帮你看数据" },
					onOpen: () => {},
					variant: "feature",
					coverIndex,
				},
			});
			expect(wrapper.text()).toContain("帮你看数据");
			expect(wrapper.text()).toContain("通用");
			return wrapper.find("img").attributes("src");
		};
		expect(coverOf(2)).toBe(
			"https://img.alicdn.com/imgextra/i3/O1CN01jFHCY61g76eKBNs8e_!!6000000004094-2-tps-1110-489.png",
		);
		expect(new Set([0, 1, 2, 3].map(coverOf)).size).toBe(4);
	});
});
