import type { KitStringTable } from "../kit-i18n/index.ts";

export interface ToastStrings {
	/** 关闭（X）钮的可访问名。 */
	close: string;
}

const toastStrings: KitStringTable<ToastStrings> = {
	"zh-CN": { close: "关闭通知" },
	en: { close: "Dismiss notification" },
};

export default toastStrings;
export { toastStrings };
