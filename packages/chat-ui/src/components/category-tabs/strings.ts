import type { KitStringTable } from "../kit-i18n/index.ts";

export interface CategoryTabsStrings {
	all: string;
	aria: string;
}

const categoryTabsStrings: KitStringTable<CategoryTabsStrings> = {
	"zh-CN": { all: "全部", aria: "广场分类" },
	en: { all: "All", aria: "Plaza categories" },
};

export default categoryTabsStrings;
export { categoryTabsStrings };
