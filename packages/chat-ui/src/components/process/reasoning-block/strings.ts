import type { KitStringTable } from "../../kit-i18n/index.ts";

export interface ReasoningBlockStrings {
	/** 卡片标题（bfal 稿「深度思考」，流式与完成同题）。 */
	label: string;
	failed: string;
	interrupted: string;
	aria: string;
}

const reasoningBlockStrings: KitStringTable<ReasoningBlockStrings> = {
	"zh-CN": {
		label: "深度思考",
		failed: "思考失败",
		interrupted: "已中断",
		aria: "思考过程",
	},
	en: {
		label: "Deep thinking",
		failed: "Reasoning failed",
		interrupted: "Interrupted",
		aria: "Reasoning",
	},
};

export default reasoningBlockStrings;
export { reasoningBlockStrings };
