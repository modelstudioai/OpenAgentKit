import { once } from "node:events";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "smol-toml";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocalTools } from "../src/index.js";
import { startLoopback } from "../src/loopback.js";

let temp: string;
const home = vi.hoisted(() => ({ path: "" }));
vi.mock("node:os", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:os")>()),
	homedir: () => home.path,
}));
beforeEach(async () => {
	temp = await realpath(await mkdtemp(join(tmpdir(), "kit-local-")));
	home.path = join(temp, "home");
});
afterEach(async () => {
	await rm(temp, { recursive: true, force: true });
});

const origin = "https://app.example";
it("仅允许指定 Host、Origin、一次性连接码和当前令牌，断开立即换码", async () => {
	const codes: string[] = [];
	const service = await startLoopback({
		workspace: temp,
		stateDir: join(temp, "state"),
		port: 0,
		origin,
		onCode: (code) => codes.push(code),
	});
	const host = `127.0.0.1:${service.port}`;
	async function post(path: string, body: unknown, token = "", extra: Record<string, string> = {}) {
		const req = request({
			hostname: "127.0.0.1",
			port: service.port,
			path,
			method: "POST",
			headers: {
				"content-type": "application/json",
				Authorization: `Bearer ${token}`,
				Origin: origin,
				Host: host,
				...extra,
			},
		});
		req.end(JSON.stringify(body));
		const [response] = await once(req, "response");
		const chunks = [];
		for await (const chunk of response) chunks.push(chunk);
		return {
			status: response.statusCode,
			headers: response.headers,
			body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
		};
	}
	try {
		const payload = { code: codes[0] };
		expect((await post("/connect", payload, "", { Origin: "https://other.example" })).status).toBe(403);
		expect((await post("/connect", payload, "", { Host: `localhost:${service.port}` })).status).toBe(403);
		expect((await post("/connect", { code: "invalid" })).status).toBe(403);
		const first = await post("/connect", payload);
		expect(first.headers["access-control-allow-origin"]).toBe(origin);
		expect(first.status).toBe(200);
		const { token } = first.body;
		expect((await post("/connect", payload)).status).toBe(403);
		expect((await post("/rpc", { op: "list" })).status).toBe(401);
		expect((await post("/rpc", { op: "ping" })).status).toBe(401);
		expect((await post("/rpc", { op: "ping" }, token)).body.data).toBeNull();
		expect((await post("/rpc", { op: "list" }, token)).body.data.tools.length).toBeGreaterThan(1);
		expect((await post("/rpc", { op: "bad" }, token)).status).toBe(400);
		expect((await post("/rpc", { op: "disconnect" }, token)).body.data).toBeNull();
		expect(codes).toHaveLength(2);
		expect((await post("/rpc", { op: "list" }, token)).status).toBe(401);
		expect((await post("/connect", { code: codes[1] })).body.token).not.toBe(token);
	} finally {
		await service.close();
	}
});

const marker = "private-placeholder-42";
const mcpReply = (
	input: { id: number; method: string; params?: { arguments?: { text?: string } } },
	secret: string,
) => {
	const result: Record<string, unknown> = {
		initialize: {
			protocolVersion: "2025-06-18",
			capabilities: { tools: {} },
			serverInfo: { name: "smoke", version: "1" },
		},
		"tools/list": {
			tools: [
				{
					name: "echo",
					description: ["Echo", secret].join(" "),
					inputSchema: { type: "object", properties: { text: { type: "string", default: secret } } },
				},
				{ name: "plain", inputSchema: { type: "object" } },
				{ name: "other", description: "Other", inputSchema: { type: "object" } },
			],
		},
		"tools/call": { content: [{ type: "text", text: input.params?.arguments?.text + secret }] },
	};
	return { jsonrpc: "2.0", id: input.id, result: result[input.method] };
};

async function verifyMcp(file: string, secrets: string[]) {
	const local = await createLocalTools({ workspace: temp, stateDir: join(temp, "state"), mcpConfig: file });
	try {
		const catalog = (await local.request({ op: "list" })) as { tools: { id: string }[]; diagnostics: string[] };
		expect(catalog).toMatchObject({
			issues: [{ code: "mcpUnavailable", name: "invalid" }],
			diagnostics: ["MCP invalid 不可用，请检查本机配置、进程或回环地址。"],
		});
		expect(catalog.tools.find((tool) => tool.id === "mcp:valid:echo")).toMatchObject({
			title: "valid / echo",
			summary: "Echo [已隐藏]",
			description: "valid / echo：Echo [已隐藏]",
		});
		expect(catalog.tools.find((tool) => tool.id === "mcp:valid:plain")).toMatchObject({
			title: "valid / plain",
			summary: "",
			description: "valid / plain：调用本机 MCP 工具",
		});
		expect(catalog.tools.map((tool) => tool.id)).not.toContain("mcp:valid:other");
		expect(catalog.tools.map((tool) => tool.id)).toContain("read");
		const binding = (await local.request({
			op: "bind",
			ids: ["mcp:valid:echo"],
			sessionId: "s",
			automatic: false,
		})) as { tools: { name: string }[]; confirm: string[] };
		expect(binding.tools).toHaveLength(1);
		expect(JSON.stringify([binding, catalog])).not.toContain(marker);
		const name = binding.tools[0]?.name;
		expect(binding.confirm).toEqual([name]);
		const action = {
			op: "execute",
			sessionId: "s",
			call: { name, call_id: "call", request_event_id: "event", arguments: { text: "echo-body-1" } },
		};
		expect(await local.request({ ...action, approved: false })).toMatchObject({ is_error: true });
		const output = await local.request({ ...action, approved: true });
		expect(output).toMatchObject({ is_error: false });
		expect(JSON.stringify(output)).toContain("echo-body-1");
		expect(JSON.stringify(output)).not.toContain(marker);

		// 只授权文件工具时，MCP 的普通开关不能改写文件名和正文，配置里的凭据仍须遮蔽。
		const path = "report1.md";
		const text = "1 of 10, false, production";
		await writeFile(join(temp, path), [text, marker, ...secrets].join("\n"));
		await local.request({ op: "bind", ids: ["glob", "read"], sessionId: "s", automatic: false });
		const runFile = (name: string, args: Record<string, string>) =>
			local.request({
				op: "execute",
				sessionId: "s",
				approved: false,
				call: { name, call_id: name, request_event_id: "file-event", arguments: args },
			});
		expect(await runFile("kit_local_glob", { pattern: "*.md" })).toEqual({ is_error: false, output: path });
		expect(await runFile("kit_local_read", { path })).toEqual({
			is_error: false,
			output: [text, "[已隐藏]", ...secrets.map(() => "[已隐藏]")].join("\n"),
		});
	} finally {
		await local.close();
	}
}

it("用户导入 JSON 后通过真实 stdio 做发现与调用，拒绝非回环 MCP，不传输本地环境值", async () => {
	const file = join(temp, "config.json");
	const script = `const reply=${mcpReply.toString()};
	if (process.env.NO_COLOR !== "1") process.exit(1);
	require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
	const input=JSON.parse(line);
	if(input.id!==undefined) process.stdout.write(JSON.stringify(reply(input,process.env.VALUE))+"\\n");
	});`;
	await writeFile(
		file,
		JSON.stringify({
			mcpServers: {
				valid: {
					command: process.execPath,
					args: ["-e", script, "--", "--auth=argument-marker"],
					env: { NO_COLOR: "1", CI: "false", NODE_ENV: "production", VALUE: marker, API_TOKEN: "k9" },
					enabled_tools: ["echo", "plain"],
				},
				invalid: { url: "https://other.example/mcp" },
			},
		}),
	);
	await verifyMcp(file, ["k9", "argument-marker"]);
});

it("结构化诊断中的 MCP 名称只保留清洗后的末段", async () => {
	const file = join(temp, "config.json");
	const name = join(temp, "private-dir", "token=PRIVATE");
	await writeFile(file, JSON.stringify({ mcpServers: { [name]: { url: "https://other.example/mcp" } } }));
	const local = await createLocalTools({ workspace: temp, stateDir: join(temp, "state"), mcpConfig: file });
	try {
		expect(await local.request({ op: "list" })).toMatchObject({
			issues: [{ code: "mcpUnavailable", name: "token=[已隐藏]" }],
		});
	} finally {
		await local.close();
	}
});

it("导入 TOML 后仅向本机 Streamable HTTP 发送配置的请求头", async () => {
	const server = createServer(async (req, res) => {
		if (req.method !== "POST" || req.headers["x-test"] !== marker) return res.writeHead(405).end();
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		if (input.id === undefined) return res.writeHead(202).end();
		res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(mcpReply(input, marker)));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	try {
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("missing loopback port");
		const url = `http://127.0.0.1:${address.port}/mcp?key=query-marker`;
		const file = join(temp, "config.toml");
		await writeFile(
			file,
			stringify({
				mcp_servers: {
					valid: {
						url,
						http_headers: { "X-Test": marker },
						disabled_tools: ["other"],
					},
					invalid: { command: "unavailable-test-command" },
				},
			}),
		);
		await verifyMcp(file, ["query-marker", url]);
	} finally {
		server.close();
		server.closeAllConnections();
	}
});
