import type { KitStringTable } from "../kit-i18n/index.ts";

/** SessionSearchDialog 文案键；count 的插值位只承载条数（数据），不带句式假设。 */
export interface SessionSearchStrings {
	title: string;
	searchPlaceholder: string;
	allTasks: string;
	selectHint: string;
	openHint: string;
	count: string;
	listAria: string;
	empty: string;
	emptyRecent?: string;
	loading: string;
	loadingMore: string;
	loadFailed?: string;
	loadMore: string;
}

const sessionSearchStrings: KitStringTable<SessionSearchStrings> = {
	"zh-CN": {
		title: "搜索任务",
		searchPlaceholder: "搜索任务",
		allTasks: "所有任务",
		selectHint: "选择",
		openHint: "打开",
		count: "{{count}} 个",
		listAria: "搜索结果列表",
		empty: "没有匹配的会话",
		emptyRecent: "暂无最近会话",
		loading: "正在搜索…",
		loadFailed: "加载失败",
		loadingMore: "正在加载更多会话…",
		loadMore: "加载更多会话",
	},
	en: {
		title: "Search tasks",
		searchPlaceholder: "Search tasks",
		allTasks: "All tasks",
		selectHint: "Select",
		openHint: "Open",
		count: "{{count}} results",
		listAria: "Search results",
		empty: "No matching sessions",
		emptyRecent: "No recent sessions",
		loading: "Searching…",
		loadFailed: "Load failed",
		loadingMore: "Loading more sessions…",
		loadMore: "Load more sessions",
	},
};

export default sessionSearchStrings;
export { sessionSearchStrings };
