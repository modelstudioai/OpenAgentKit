import type { KitStringTable } from "../kit-i18n/index.ts";

export interface PromptDialogStrings {
	confirm: string;
	cancel: string;
	inputAria: string;
}

const promptDialogStrings: KitStringTable<PromptDialogStrings> = {
	"zh-CN": { confirm: "保存", cancel: "取消", inputAria: "名称" },
	en: { confirm: "Save", cancel: "Cancel", inputAria: "Name" },
};

export default promptDialogStrings;
export { promptDialogStrings };
