import type { KitStringTable } from "../kit-i18n/index.ts";

export interface ToastStrings {
	notification: string;
	viewport: string;
}

const toastStrings: KitStringTable<ToastStrings> = {
	"zh-CN": { notification: "通知", viewport: "通知（{hotkey}）" },
	en: { notification: "Notification", viewport: "Notifications ({hotkey})" },
};

export default toastStrings;
