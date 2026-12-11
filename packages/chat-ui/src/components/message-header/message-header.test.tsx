import type { ChatMessage } from "@openagentkit/sdk/messages";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Message } from "../message/index.tsx";
import { MessageHeader } from "./index.tsx";

describe("消息头部", () => {
	// 缺省分段不渲染占位；时间等业务文案由调用方格式化后传入。
	it("按传入渲染头像、名称与时间，缺省分段不渲染", () => {
		const html = renderToStaticMarkup(<MessageHeader avatarUrl="/brand/logo.svg" name="智能体" time="14:30" />);
		expect(html).toContain('src="/brand/logo.svg"');
		expect(html).toContain("智能体");
		expect(html).toContain("14:30");
		const minimal = renderToStaticMarkup(<MessageHeader name="只有名称" />);
		expect(minimal).not.toContain("<img");
	});

	// 自定义头像节点优先于地址；Message 提供头部时操作行不再回落显示时间。
	it("自定义头像节点优先，Message 提供头部时操作行时间回落关闭", () => {
		const avatar = <i data-testid="custom-avatar" />;
		const html = renderToStaticMarkup(<MessageHeader avatar={avatar} avatarUrl="/brand/logo.svg" name="智能体" />);
		expect(html).toContain('data-testid="custom-avatar"');
		expect(html).not.toContain("<img");
		const message: ChatMessage = {
			id: "done",
			role: "assistant",
			status: "done",
			parts: [{ type: "text", text: "回答" }],
			createdAt: "2026-11-09T06:30:00Z",
		};
		const withHeader = renderToStaticMarkup(
			<Message message={message} header={<MessageHeader name="智能体" time="14:30" />} />,
		);
		expect(withHeader).toContain("14:30");
		expect(withHeader.match(/<time /g)).toBeNull();
		const withoutHeader = renderToStaticMarkup(<Message message={message} />);
		expect(withoutHeader.match(/<time /g)).toHaveLength(1);
	});
});
