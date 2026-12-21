import type { KitStringTable } from "../kit-i18n/index.ts";

/** SidebarCollapseHandle 文案键：折叠/展开两态的无障碍标签与 title。 */
export interface SidebarCollapseHandleStrings {
	collapse: string;
	expand: string;
}

const sidebarCollapseHandleStrings: KitStringTable<SidebarCollapseHandleStrings> = {
	"zh-CN": { collapse: "收起侧栏", expand: "展开侧栏" },
	en: { collapse: "Collapse sidebar", expand: "Expand sidebar" },
};

export default sidebarCollapseHandleStrings;
export { sidebarCollapseHandleStrings };
