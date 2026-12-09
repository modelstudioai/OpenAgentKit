import type { PlazaEntry } from "@openagentkit/sdk/protocol";
import { describe, expect, it } from "vitest";
import { featureEntries, pick, plazaCategoryName } from "./sections.ts";

const t = (key: string) => key;

function entry(slug: string, overrides: Partial<PlazaEntry> = {}): PlazaEntry {
	return {
		slug,
		display_name: slug,
		suggested_prompts: [],
		capabilities: { streaming: true, fileUpload: true, artifacts: true, threads: true, reasoning: true },
		category: "general",
		featured: false,
		stats: { mine: false, turns_30d: 0 },
		...overrides,
	};
}

describe("广场分区派生", () => {
	it("精选一行按 featured 序号取条目，最多 4 条", () => {
		const agents = [1, 2, 3, 4, 5].map((index) => entry(`a${index}`));
		expect(featureEntries(agents, ["a3", "a1", "a5", "a2", "a4"]).map((item) => item.slug)).toEqual([
			"a3",
			"a1",
			"a5",
			"a2",
		]);
	});

	it("没有精选时回落全部已上架的前几条", () => {
		const agents = [1, 2, 3, 4, 5].map((index) => entry(`a${index}`));
		expect(featureEntries(agents, []).map((item) => item.slug)).toEqual(["a1", "a2", "a3", "a4"]);
	});

	// featured 序号指向的条目不在这份快照里时只挑得到的：过滤后的列表挑不到条目，调用方须传未过滤快照。
	it("slug 映射不到条目时跳过", () => {
		expect(pick([entry("a1")], ["a1", "a2"]).map((item) => item.slug)).toEqual(["a1"]);
	});

	it("分类名走 plaza 命名空间文案", () => {
		expect(plazaCategoryName(t, "coding")).toBe("categories.coding");
	});
});
