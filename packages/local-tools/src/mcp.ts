import { readFile, stat } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";
import { parse } from "smol-toml";
import { z } from "zod";
import { LocalError, type Privacy, type ReportIssue, type Tool, toolName } from "./tools.js";

const strings = z.record(z.string(), z.string());
const server = z.object({
	command: z.string().min(1).optional(),
	args: z.array(z.string()).optional(),
	env: strings.optional(),
	env_vars: z.array(z.string()).optional(),
	cwd: z.string().optional(),
	url: z.string().optional(),
	http_headers: strings.optional(),
	headers: strings.optional(),
	env_http_headers: strings.optional(),
	bearer_token_env_var: z.string().optional(),
	enabled: z.boolean().optional(),
	disabled: z.boolean().optional(),
	enabled_tools: z.array(z.string()).optional(),
	disabled_tools: z.array(z.string()).optional(),
});
const timeout = 10000;

function environment(key: string) {
	const value = process.env[key];
	if (!value) throw new LocalError("缺少本机 MCP 环境变量。");
	return value;
}

function expand(value: string) {
	return value.replace(/\$\{([A-Za-z_]\w*)\}/g, (_, key: string) => environment(key));
}

// 只豁免已知开关的普通取值。未知变量、其他变量转入的值和短凭据仍按原值遮蔽。
function publicSetting(key: string, value: string, original?: string) {
	if (original && original !== value && original !== `\${${key}}`) return false;
	if (key === "NODE_ENV") return /^(?:development|test|production)$/.test(value);
	return (
		/^(?:NO_COLOR|FORCE_COLOR|CLICOLOR|CLICOLOR_FORCE|CI|DEBUG|PYTHONUNBUFFERED|PYTHONDONTWRITEBYTECODE)$/.test(key) &&
		/^(?:[0-3]|true|false|yes|no|on|off)$/i.test(value)
	);
}

function httpTransport(address: string, config: z.output<typeof server>, privacy: Privacy) {
	const url = new URL(expand(address));
	if (
		!["http:", "https:"].includes(url.protocol) ||
		!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
		url.username ||
		url.password
	) {
		throw new LocalError("MCP HTTP 服务必须使用本机回环地址。");
	}
	if (url.hostname === "localhost") url.hostname = "127.0.0.1";
	const headers = new Headers();
	for (const [key, value] of Object.entries({ ...config.http_headers, ...config.headers }))
		headers.set(key, expand(value));
	for (const [key, value] of Object.entries(config.env_http_headers ?? {})) headers.set(key, environment(value));
	if (config.bearer_token_env_var) headers.set("Authorization", `Bearer ${environment(config.bearer_token_env_var)}`);
	const credentials = headers.get("authorization")?.replace(/^(?:Bearer|Basic)\s+/i, "");
	// 完整地址优先，否则先替换查询参数会让地址无法匹配。
	privacy.remember([url.href, ...headers.values(), ...url.searchParams.values(), credentials ?? ""]);
	return new StreamableHTTPClientTransport(url, {
		requestInit: { headers, redirect: "error" },
		fetch: (request, init) => {
			const target = new URL(request instanceof Request ? request.url : String(request));
			if (target.origin !== url.origin) throw new LocalError("拒绝非本机 MCP 请求。");
			return fetch(request, { ...init, redirect: "error" });
		},
	});
}

function transport(config: z.output<typeof server>, file: string, cwd: string, privacy: Privacy) {
	if (config.url && config.command) throw new LocalError("不支持同时配置 URL 与本地命令。");
	if (config.url) return httpTransport(config.url, config, privacy);
	if (!config.command) throw new LocalError("缺少 MCP 启动命令。");
	const env: Record<string, string> = Object.create(null);
	for (const [key, value] of Object.entries(config.env ?? {})) env[key] = expand(value);
	for (const key of config.env_vars ?? []) env[key] = environment(key);
	const args = (config.args ?? []).map(expand);
	privacy.remember([
		...Object.entries(env).flatMap(([key, value]) => (publicSetting(key, value, config.env?.[key]) ? [] : [value])),
		...args.filter((arg) => arg.length >= 8).flatMap((arg) => [arg, arg.split("=").slice(1).join("=")]),
	]);
	return new StdioClientTransport({
		command: config.command,
		args,
		env,
		cwd: config.cwd ? resolve(dirname(file), config.cwd) : cwd,
		stderr: "ignore",
		maxBufferSize: 1024 * 1024,
	});
}

// 不把配置里的 URL、headers、env、命令行或远端返回的示例默认值放入 Function 声明。
function parameters(input: Record<string, unknown>, privacy: Privacy) {
	// properties 等映射内的键是业务字段名。只移除 Schema 注解，保留同名参数的类型和约束。
	const fieldMaps = new WeakSet<object>();
	const encoded = JSON.stringify(input, function (key, value) {
		if (!fieldMaps.has(this)) {
			if (["default", "examples", "$schema"].includes(key)) return undefined;
			if (
				value &&
				typeof value === "object" &&
				["properties", "patternProperties", "dependentSchemas", "$defs", "definitions"].includes(key)
			)
				fieldMaps.add(value);
		}
		return typeof value === "string" ? privacy.clean(value, 1024) : value;
	});
	if (Buffer.byteLength(encoded) > 32768) throw new LocalError("MCP 工具声明过大。");
	return JSON.parse(encoded) as Record<string, unknown>;
}

function localMcpTool(client: Client, service: string, tool: McpTool, privacy: Privacy): Tool {
	const id = `mcp:${service}:${tool.name}`;
	// 分开清洗，长服务名也要给实际操作名留出位置。
	const label = `${privacy.clean(service, 80)} / ${privacy.clean(tool.name, 96)}`;
	const summary = privacy.clean(
		tool.description?.trim() || tool.title?.trim() || tool.annotations?.title?.trim() || "",
		768,
	);
	return {
		id,
		label,
		title: label,
		summary,
		kind: "mcp",
		description: `${label}：${summary || "调用本机 MCP 工具"}`,
		actions: [
			{
				spec: {
					type: "function",
					name: toolName("mcp", id),
					description: summary ? `本机 MCP ${label}：${summary}` : `本机 MCP ${label}`,
					parameters: parameters(tool.inputSchema, privacy),
				},
				confirmation: true,
				async run(args, signal) {
					const reply = await client.callTool({ name: tool.name, arguments: args }, undefined, {
						timeout: 55000,
						signal,
					});
					const output =
						reply.structuredContent ??
						(Array.isArray(reply.content) ? reply.content.filter((part) => part.type === "text") : []);
					return { output: JSON.stringify(output ?? []), is_error: reply.isError === true };
				},
			},
		],
	};
}

async function discover(
	client: Client,
	name: string,
	privacy: Privacy,
	signal: AbortSignal,
	config: z.output<typeof server>,
) {
	const result: Tool[] = [];
	let cursor: string | undefined;
	do {
		const page = await client.listTools(cursor ? { cursor } : undefined, { timeout, signal });
		for (const tool of page.tools) {
			if (
				config.disabled_tools?.includes(tool.name) ||
				(config.enabled_tools && !config.enabled_tools.includes(tool.name))
			)
				continue;
			result.push(localMcpTool(client, name, tool, privacy));
			if (result.length >= 200) return result;
		}
		cursor = page.nextCursor;
	} while (cursor);
	return result;
}

export class McpInventory {
	private readonly clients = new Set<Client>();

	async close() {
		const clients = [...this.clients];
		this.clients.clear();
		await Promise.allSettled(clients.map((client) => client.close()));
	}

	async list(file: string, workspace: string, privacy: Privacy, report: ReportIssue, abort: AbortSignal) {
		const info = await stat(file);
		if (!info.isFile() || info.size > 1024 * 1024) throw new LocalError("MCP 配置不是有效文件。");
		const body = await readFile(file, "utf8");
		const config = extname(file).toLowerCase() === ".toml" ? parse(body) : JSON.parse(body);
		const servers = z.record(z.string(), z.unknown()).parse(config.mcp_servers ?? config.mcpServers);
		const entries = Object.entries(servers);
		if (entries.length > 32) throw new LocalError("最多同时导入 32 个 MCP 服务。");
		const lists = await Promise.all(
			entries.map(async ([name, raw]): Promise<Tool[]> => {
				const client = new Client({ name: "openagentkit-local-tools", version: "1.0.0" });
				try {
					const cfg = server.parse(raw);
					if (cfg.disabled || cfg.enabled === false) return [];
					const target = transport(cfg, file, workspace, privacy);
					const signal = AbortSignal.any([abort, AbortSignal.timeout(timeout)]);
					signal.throwIfAborted();
					this.clients.add(client);
					await client.connect(target, { timeout, signal });
					return await discover(client, name, privacy, signal, cfg);
				} catch {
					this.clients.delete(client);
					await client.close().catch(() => {});
					report("mcpUnavailable", privacy.clean(`MCP ${name} 不可用，请检查本机配置、进程或回环地址。`, 240), name);
					return [];
				}
			}),
		);
		return lists.flat();
	}
}
