import type { KitStringTable } from "../kit-i18n/index.ts";

/** Message 文案键。消息时间戳维持拍板格式，不进词典。 */
export interface MessageStrings {
	sending: string;
	sendFailed: string;
	generationFailed: string;
	awaitingClarification: string;
	clarificationAnswered: string;
	clarificationNote: string;
	clarificationChoiceSeparator: string;
	interrupted: string;
	unrecognizedPrefix: string;
	serializeFallback: string;
	actionsAriaLabel: string;
	/** 助手操作条的重新生成按钮（模型体验稿）；提供 onRegenerate 才渲染。 */
	regenerate: string;
	/** 用户气泡长文本折叠开关（bfal 稿 19 行折叠）。 */
	showMore: string;
	collapse: string;
}

const messageStrings: KitStringTable<MessageStrings> = {
	"zh-CN": {
		sending: "发送中…",
		sendFailed: "发送失败",
		generationFailed: "生成失败",
		awaitingClarification: "等待你的回答",
		clarificationAnswered: "已回答",
		clarificationNote: "补充说明",
		clarificationChoiceSeparator: "、",
		interrupted: "已中断",
		unrecognizedPrefix: "未识别内容：",
		serializeFallback: "内容无法序列化",
		actionsAriaLabel: "消息操作",
		regenerate: "重新生成",
		showMore: "显示更多",
		collapse: "收起",
	},
	en: {
		sending: "Sending…",
		sendFailed: "Send failed",
		generationFailed: "Generation failed",
		awaitingClarification: "Waiting for your answers",
		clarificationAnswered: "Answered",
		clarificationNote: "Additional context",
		clarificationChoiceSeparator: ", ",
		interrupted: "Interrupted",
		unrecognizedPrefix: "Unrecognized content: ",
		serializeFallback: "Content could not be serialized",
		actionsAriaLabel: "Message actions",
		regenerate: "Regenerate",
		showMore: "Show more",
		collapse: "Show less",
	},
};

export default messageStrings;
export { messageStrings };
