import { describe, expect, it } from "vitest";
import { parseMcpAppEventResult } from "../src/gateway/shared/mcp-app-client.ts";

describe("MCP App 工具结果", () => {
	it("将 MA 事件的空注解映射到可发送给 App 的 MCP 结果", () => {
		const parsed = parseMcpAppEventResult({
			isError: false,
			content: [{ type: "text", text: '{"todos":[]}', annotations: null }],
			structuredContent: { todos: [] },
		});
		expect(parsed?.content).toEqual([{ type: "text", text: '{"todos":[]}' }]);
		expect(parsed?.structuredContent).toEqual({ todos: [] });
	});
});
