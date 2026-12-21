import type { KitStringTable } from "../kit-i18n/index.ts";

export interface ConfirmDialogStrings {
	confirm: string;
	cancel: string;
	/** 关闭（X）钮的可访问名。 */
	close: string;
}

const confirmDialogStrings: KitStringTable<ConfirmDialogStrings> = {
	"zh-CN": { confirm: "确认", cancel: "取消", close: "关闭" },
	en: { confirm: "Confirm", cancel: "Cancel", close: "Close" },
};

export default confirmDialogStrings;
export { confirmDialogStrings };
