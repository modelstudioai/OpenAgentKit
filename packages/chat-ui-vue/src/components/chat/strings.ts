import type { KitStringTable } from "../kit-i18n/index.ts";

export interface ChatStrings {
	sending: string;
	awaitingApproval: string;
	backToBottom: string;
}

const chatStrings: KitStringTable<ChatStrings> = {
	"zh-CN": { sending: "发送中…", awaitingApproval: "等待审批", backToBottom: "回到底部" },
	en: { sending: "Sending…", awaitingApproval: "Awaiting approval", backToBottom: "Back to bottom" },
};

export default chatStrings;
export { chatStrings };
