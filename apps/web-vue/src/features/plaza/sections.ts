import type { PlazaCategory, PlazaEntry } from "@openagentkit/sdk/protocol";

export type PlazaTranslate = (key: string) => string;

/** 精选一行最多展示的条数，与大屏列数一致。 */
export const FEATURE_LIMIT = 4;

export function plazaCategoryName(t: PlazaTranslate, id: PlazaCategory): string {
	switch (id) {
		case "general":
			return t("categories.general");
		case "writing":
			return t("categories.writing");
		case "coding":
			return t("categories.coding");
		case "data":
			return t("categories.data");
		case "other":
			return t("categories.other");
	}
}

/** 按 slug 列表取条目：featured 是服务端给的 slug 序，要映射回 entry 才能渲染卡片。 */
export function pick(agents: PlazaEntry[], slugs: string[]): PlazaEntry[] {
	const bySlug = new Map(agents.map((entry) => [entry.slug, entry]));
	return slugs.flatMap((slug) => {
		const entry = bySlug.get(slug);
		return entry ? [entry] : [];
	});
}

/**
 * 精选一行：优先按 featured 序号取条目；featured 为空时回落全部已上架的前几条，
 * 保证首页精选区永远有内容（与 infra MCP 广场一致）。
 * `baseAgents` 必须是未过滤的快照：featured 是全局序号，用分类/搜索过滤后的列表会挑不到条目。
 */
export function featureEntries(baseAgents: PlazaEntry[], featuredSlugs: string[]): PlazaEntry[] {
	const picked = pick(baseAgents, featuredSlugs);
	return (picked.length > 0 ? picked : baseAgents).slice(0, FEATURE_LIMIT);
}
