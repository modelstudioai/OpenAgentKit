import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const resourceUri = "ui://openagentkit-todo/panel.html";
const html = readFileSync(new URL("todo-app.html", import.meta.url), "utf8");
const agentToken = process.env.TODO_MCP_AGENT_TOKEN;
const appToken = process.env.TODO_MCP_APP_TOKEN;
if (!agentToken || !appToken || agentToken === appToken) throw new Error("需要独立的 MA 和 App 凭据");

type Todo = { id: string; title: string; completed: boolean };
const todos = new Map<string, Todo>();

function matches(value: string | undefined, token: string): boolean {
	const expected = Buffer.from(`Bearer ${token}`);
	const received = Buffer.from(value ?? "");
	return expected.length === received.length && timingSafeEqual(expected, received);
}

function todoResult() {
	const structuredContent = { todos: [...todos.values()] };
	return { structuredContent, content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }] };
}

function createTodoServer(writable: boolean) {
	const server = new McpServer({ name: "openagentkit-todo", version: "1.0.0" });
	server.registerResource("TODO 面板", resourceUri, { mimeType: "text/html;profile=mcp-app" }, async () => ({
		contents: [{ uri: resourceUri, mimeType: "text/html;profile=mcp-app", text: html }],
	}));
	server.registerTool(
		"todo_list",
		{
			description: "列出远程待办并在对话中打开 TODO 面板。",
			inputSchema: {},
			annotations: { readOnlyHint: true },
			_meta: { ui: { resourceUri } },
		},
		async () => todoResult(),
	);
	if (writable) {
		server.registerTool(
			"todo_create",
			{
				description: "根据用户在 TODO 面板中提交的标题新增待办。",
				inputSchema: { title: z.string().trim().min(1).max(120) },
				annotations: { destructiveHint: false },
				_meta: { ui: { visibility: ["app"] } },
			},
			async ({ title }) => {
				if (todos.size >= 100) {
					return { isError: true, content: [{ type: "text", text: "演示待办已达到上限。" }] };
				}
				const id = randomUUID();
				todos.set(id, { id, title, completed: false });
				return todoResult();
			},
		);
		server.registerTool(
			"todo_complete",
			{
				description: "标记用户在 TODO 面板中选中的待办为完成。",
				inputSchema: { id: z.uuid() },
				annotations: { destructiveHint: false, idempotentHint: true },
				_meta: { ui: { visibility: ["app"] } },
			},
			async ({ id }) => {
				const todo = todos.get(id);
				if (!todo) return { isError: true, content: [{ type: "text", text: "待办已不存在。" }] };
				todo.completed = true;
				return todoResult();
			},
		);
	}
	return server;
}

createServer(async (request, response) => {
	if (request.url !== "/mcp") return response.writeHead(404).end();
	const writable = matches(request.headers.authorization, appToken);
	if (!writable && !matches(request.headers.authorization, agentToken)) {
		return response.writeHead(401, { "www-authenticate": "Bearer" }).end();
	}
	if (request.method !== "POST") return response.writeHead(405, { allow: "POST" }).end();

	const server = createTodoServer(writable);
	const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
	response.once("close", () => void server.close().catch(() => undefined));
	try {
		await server.connect(transport);
		await transport.handleRequest(request, response);
	} catch {
		if (!response.headersSent) response.writeHead(500).end();
	}
}).listen(Number(process.env.TODO_MCP_PORT ?? 9000), "0.0.0.0");
