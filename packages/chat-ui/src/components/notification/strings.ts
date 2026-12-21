import type { KitStringTable } from "../kit-i18n/index.ts";

export interface NotificationStrings {
	/** 关闭（X）钮的可访问名。 */
	close: string;
}

const notificationStrings: KitStringTable<NotificationStrings> = {
	"zh-CN": { close: "关闭通知" },
	en: { close: "Dismiss notification" },
};

export default notificationStrings;
export { notificationStrings };
