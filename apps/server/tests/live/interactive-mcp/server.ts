import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { registerSalesApp } from "./sales.ts";

const agentToken = process.env.MCP_DEMO_AGENT_TOKEN;
const hostToken = process.env.MCP_DEMO_HOST_TOKEN;
if (!agentToken || !hostToken || agentToken === hostToken) throw new Error("需要独立的 MA 和宿主令牌");
const salesOnly = process.env.MCP_DEMO_PROFILE === "sales";

const apps = [
	{ key: "vehicle", title: "选车助手", description: "打开选车助手，按用途查找演示车型。" },
	{ key: "training", title: "百炼训练任务", description: "打开百炼训练任务表单，填写并核对训练配置。" },
] as const;
const vehicles = [
	{
		id: "s3",
		name: "示例·晨光 S3",
		type: "轿车",
		energy: "纯电",
		use: "通勤",
		price: 12.8,
		seats: 5,
		detail: "标称续航 510 km，车身紧凑，适合城市通勤。",
	},
	{
		id: "s5",
		name: "示例·轻行 S5",
		type: "轿车",
		energy: "燃油",
		use: "通勤",
		price: 10.8,
		seats: 5,
		detail: "1.5T 燃油动力，维护便利，适合日常通勤。",
	},
	{
		id: "x6",
		name: "示例·远山 X6",
		type: "SUV",
		energy: "纯电",
		use: "家用",
		price: 18.6,
		seats: 5,
		detail: "标称续航 580 km，后排可放倒，适合家庭周末出游。",
	},
	{
		id: "x8",
		name: "示例·星野 X8",
		type: "SUV",
		energy: "纯电",
		use: "家用",
		price: 22.9,
		seats: 6,
		detail: "标称续航 640 km，独立第二排，留有较大的行李空间。",
	},
	{
		id: "m7",
		name: "示例·合家 M7",
		type: "MPV",
		energy: "插混",
		use: "家用",
		price: 24.7,
		seats: 7,
		detail: "纯电续航 140 km，配双侧滑门，适合带老人和儿童出行。",
	},
	{
		id: "m8",
		name: "示例·长旅 M8",
		type: "MPV",
		energy: "插混",
		use: "长途",
		price: 29.8,
		seats: 7,
		detail: "纯电续航 180 km，第三排可折叠，适合长途多乘员出行。",
	},
] as const;

function matches(value: string | undefined, token: string) {
	const actual = Buffer.from(value ?? "");
	const expected = Buffer.from(`Bearer ${token}`);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function search(query: string) {
	const normalized = query.toUpperCase();
	const kinds = ["轿车", "SUV", "MPV"].filter((item) => normalized.includes(item));
	const energy = ["纯电", "燃油", "插混"].filter((item) => normalized.includes(item));
	const uses = ["家用", "通勤", "长途"].filter((item) => normalized.includes(item));
	const budget = normalized.match(/(\d+(?:\.\d+)?)\s*万(?:元)?\s*(?:以内|以下|内)/);
	if (!kinds.length && !energy.length && !uses.length && !budget) {
		return vehicles.filter((item) => item.name.toUpperCase().includes(normalized));
	}
	return vehicles.filter(
		(item) =>
			(!kinds.length || kinds.includes(item.type)) &&
			(!energy.length || energy.includes(item.energy)) &&
			(!uses.length || uses.includes(item.use)) &&
			(!budget || item.price <= Number(budget[1])),
	);
}

function result(data: Record<string, unknown>) {
	return { structuredContent: data, content: [{ type: "text" as const, text: JSON.stringify(data) }] };
}

function createMcp(host: boolean) {
	const server = new McpServer({ name: "openagentkit-interactive-demo", version: "1.0.0" });
	if (salesOnly) {
		registerSalesApp(server, host);
		return server;
	}
	for (const app of apps) {
		const uri = `ui://openagentkit-demo/${app.key}.html`;
		server.registerResource(app.title, uri, { mimeType: "text/html;profile=mcp-app" }, async () => ({
			contents: [
				{
					uri,
					mimeType: "text/html;profile=mcp-app",
					text: readFileSync(new URL(`${app.key}.html`, import.meta.url), "utf8"),
				},
			],
		}));
		server.registerTool(
			`${app.key}_open`,
			{
				description: app.description,
				inputSchema: app.key === "vehicle" ? { query: z.string().trim().min(1).max(100).optional() } : {},
				annotations: { readOnlyHint: true },
				_meta: { ui: { resourceUri: uri } },
			},
			async (input: { query?: string }) => result({ app: app.key, ...(input.query ? { query: input.query } : {}) }),
		);
	}
	if (host) {
		server.registerTool(
			"vehicle_search",
			{
				description: "按用途、车型、能源或预算搜索虚构的演示车型。",
				inputSchema: { query: z.string().trim().min(1).max(100) },
				annotations: { readOnlyHint: true },
				_meta: { ui: { visibility: ["app"] } },
			},
			async ({ query }) => result({ vehicles: search(query).map(({ detail: _detail, ...summary }) => summary) }),
		);
		server.registerTool(
			"vehicle_get",
			{
				description: "读取选中的演示车型详情。",
				inputSchema: { id: z.string().max(40) },
				annotations: { readOnlyHint: true },
				_meta: { ui: { visibility: ["app"] } },
			},
			async ({ id }) => result({ vehicle: vehicles.find((item) => item.id === id) ?? null }),
		);
	}
	return server;
}

createServer(async (request, response) => {
	if (request.url !== "/mcp") return response.writeHead(404).end();
	const host = matches(request.headers.authorization, hostToken);
	if (!host && !matches(request.headers.authorization, agentToken)) {
		return response.writeHead(401, { "www-authenticate": "Bearer" }).end();
	}
	if (request.method !== "POST") return response.writeHead(405, { allow: "POST" }).end();
	const server = createMcp(host);
	const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
	response.once("close", () => void server.close().catch(() => undefined));
	try {
		await server.connect(transport);
		await transport.handleRequest(request, response);
	} catch {
		if (!response.headersSent) response.writeHead(500).end();
	}
}).listen(Number(process.env.MCP_DEMO_PORT ?? 9000), "0.0.0.0");
