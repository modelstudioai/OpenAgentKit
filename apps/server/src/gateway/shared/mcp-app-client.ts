import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { KitError } from "@openagentkit/sdk/protocol";
import type { McpAppConfig } from "../../config.ts";

type Target = Pick<McpAppConfig, "url" | "token">;

/** MA 事件会给 MCP 可选注解补 null，发给 App 前还原成标准 MCP 内容块。 */
export function parseMcpAppEventResult(value: unknown) {
	if (!value || typeof value !== "object" || !("content" in value) || !Array.isArray(value.content)) return undefined;
	const content = value.content.map((block) => {
		if (!block || typeof block !== "object" || block.annotations !== null) return block;
		const { annotations: _annotations, ...entry } = block;
		return entry;
	});
	const parsed = CallToolResultSchema.safeParse({ ...value, content });
	return parsed.success ? parsed.data : undefined;
}

export async function readMcpAppHtml(client: Client, name: string, signal: AbortSignal) {
	const seen = new Set<string>();
	let cursor: string | undefined;
	do {
		const page = await client.listTools(cursor ? { cursor } : undefined, { signal });
		const tool = page.tools.find((item) => item.name === name);
		if (tool) {
			const ui = tool._meta?.ui as { resourceUri?: unknown } | undefined;
			const uri = ui?.resourceUri;
			if (typeof uri === "string" && uri.startsWith("ui://")) return { uri, html: await readHtml(client, uri, signal) };
			break;
		}
		cursor = page.nextCursor;
		if (cursor && seen.has(cursor)) throw new KitError("provider_error", "MCP 工具分页游标重复");
		if (cursor) seen.add(cursor);
	} while (cursor);
	throw new KitError("not_found", "该工具没有 MCP App 界面");
}

async function readHtml(client: Client, uri: string, signal: AbortSignal) {
	const resource = await client.readResource({ uri }, { signal });
	const content = resource.contents.find((entry) => entry.uri === uri && "text" in entry);
	if (
		content?.mimeType !== "text/html;profile=mcp-app" ||
		!("text" in content) ||
		Buffer.byteLength(content.text) > 1024 * 1024
	) {
		throw new KitError("provider_error", "远程 MCP App 界面资源无效");
	}
	return content.text;
}

/** 连接地址与 Authorization 都来自服务端配置。禁止跟随远端重定向。 */
export async function withMcpAppClient<T>(target: Target, signal: AbortSignal, run: (client: Client) => Promise<T>) {
	const client = new Client({ name: "OpenAgentKit", version: "1.0.0" });
	const transport = new StreamableHTTPClientTransport(new URL(target.url), {
		requestInit: { headers: { Authorization: `Bearer ${target.token}` } },
		fetch: (input, init) =>
			fetch(input, {
				...init,
				redirect: "error",
				signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
			}),
	});
	try {
		await client.connect(transport, { signal });
		return await run(client);
	} catch (error) {
		if (error instanceof KitError) throw error;
		throw new KitError("provider_error", "远程 MCP App 请求失败");
	} finally {
		await client.close().catch(() => undefined);
	}
}
