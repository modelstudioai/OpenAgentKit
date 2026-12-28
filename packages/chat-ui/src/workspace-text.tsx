/** workspace 轻量入口的默认正文。外部文本由 React 转义，宿主可以通过 renderMessageContent 提供安全的富文本。 */
export function Markdown({ children }: { children: string }) {
	return <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{children}</div>;
}

/** 工具值已由调用方提供格式化文本。 */
export function HighlightTokens({ text }: { text: string; language: string }) {
	return text;
}
