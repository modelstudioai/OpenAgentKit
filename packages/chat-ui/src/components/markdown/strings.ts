import type { KitStringTable } from "../kit-i18n/index.ts";

export interface MarkdownStrings {
	table: string;
	/** 表格宽于卡片时的横滚提示（bfal 稿「左右滚动查看更多」）。 */
	scrollHint: string;
}

const markdownStrings: KitStringTable<MarkdownStrings> = {
	"zh-CN": { table: "表格", scrollHint: "左右滚动查看更多" },
	en: { table: "Table", scrollHint: "Scroll horizontally to see more" },
};

export default markdownStrings;
export { markdownStrings };
