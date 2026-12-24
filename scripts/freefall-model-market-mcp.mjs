import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const require = createRequire(new URL("../packages/local-tools/package.json", import.meta.url));
const { Server } = require("@modelcontextprotocol/sdk/server/index.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const { CallToolRequestSchema, ListToolsRequestSchema } = require("@modelcontextprotocol/sdk/types.js");
const { z } = require("zod");
const run = promisify(execFile);
const launcher = fileURLToPath(new URL("./freefall-model-market.sh", import.meta.url));
const input = z.strictObject({
	model_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
	api_protocol: z.enum(["OpenAI兼容", "DashScope", "Anthropic"]),
});
const schema = z.toJSONSchema(input);
const name = "inspect_bailian_model";
const server = new Server(
	{ name: "openagentkit-bailian-model-market", version: "0.1.0" },
	{ capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, () => ({
	tools: [
		{
			name,
			description: "在隔离的百炼北京模型广场搜索模型，进入详情并选择 API 代码示例协议，返回核验后的页面状态。",
			inputSchema: schema,
		},
	],
}));

server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
	const args = input.safeParse(params.arguments);
	if (params.name !== name || !args.success) {
		return { isError: true, content: [{ type: "text", text: "模型 ID 或 API 协议无效。" }] };
	}
	try {
		const { stdout } = await run("/bin/sh", [launcher, args.data.model_id, args.data.api_protocol], {
			signal,
			timeout: 35000,
			maxBuffer: 65536,
		});
		const state = JSON.parse(stdout.trim());
		return { structuredContent: state, content: [{ type: "text", text: JSON.stringify(state) }] };
	} catch {
		return { isError: true, content: [{ type: "text", text: "未能核实模型详情和协议标签。请检查演示窗口后再试。" }] };
	}
});

await server.connect(new StdioServerTransport());
