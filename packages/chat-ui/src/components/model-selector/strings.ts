import type { KitStringTable } from "../kit-i18n/index.ts";

export interface ModelSelectorStrings {
	triggerAria: string;
	smartModes: string;
	recommended: string;
	vision: string;
}

const modelSelectorStrings: KitStringTable<ModelSelectorStrings> = {
	"zh-CN": {
		triggerAria: "选择模型",
		smartModes: "智能模式",
		recommended: "推荐模型",
		vision: "视觉理解",
	},
	en: {
		triggerAria: "Select model",
		smartModes: "Smart modes",
		recommended: "Recommended models",
		vision: "Vision",
	},
};

export default modelSelectorStrings;
export { modelSelectorStrings };
