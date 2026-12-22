import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { registerRestaurantApp, restaurantServerInfo } from "./register.mjs";

const agentToken = process.env.MCP_DEMO_AGENT_TOKEN;
const hostToken = process.env.MCP_DEMO_HOST_TOKEN;
if (!agentToken || !hostToken || agentToken === hostToken) throw new Error("需要独立的 MA 和 Kit 宿主令牌");
const panel = readFileSync(new URL("panel.html", import.meta.url), "utf8");

function matches(authorization, token) {
	const provided = Buffer.from(authorization ?? "");
	const expected = Buffer.from(`Bearer ${token}`);
	return provided.length === expected.length && timingSafeEqual(provided, expected);
}

createServer(async (request, response) => {
	if (request.url !== "/mcp") return response.writeHead(404).end();
	const host = matches(request.headers.authorization, hostToken);
	if (!host && !matches(request.headers.authorization, agentToken)) {
		return response.writeHead(401, { "www-authenticate": "Bearer" }).end();
	}
	if (request.method !== "POST") return response.writeHead(405, { allow: "POST" }).end();
	const server = new McpServer(restaurantServerInfo);
	registerRestaurantApp(server, panel, host);
	const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
	response.once("close", () => void server.close().catch(() => undefined));
	try {
		await server.connect(transport);
		await transport.handleRequest(request, response);
	} catch {
		if (!response.headersSent) response.writeHead(500).end();
	}
}).listen(Number(process.env.MCP_DEMO_PORT ?? 9000), process.env.MCP_DEMO_HOST ?? "0.0.0.0");
