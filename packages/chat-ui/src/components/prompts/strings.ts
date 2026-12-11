import type { KitStringTable } from "../kit-i18n/index.ts";

export interface PromptsStrings {
	/** 条带尾部「查看更多」翻页钮的无障碍名称 */
	more: string;
	/** 条带头部「往回翻」翻页钮的无障碍名称 */
	previous: string;
}

const promptsStrings: KitStringTable<PromptsStrings> = {
	"zh-CN": { more: "更多建议", previous: "上一页建议" },
	en: { more: "More prompts", previous: "Previous prompts" },
};

export default promptsStrings;
export { promptsStrings };
