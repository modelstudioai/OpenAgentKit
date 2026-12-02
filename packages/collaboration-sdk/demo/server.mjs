import { randomUUID } from "node:crypto";
import { EventEmitter, on } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { createCollaborationCenter, createOpenAiAgentsApi } from "@openagentkit/collaboration-center";

const content = {
	"/pc": ["text/html; charset=utf-8", new URL("pc/dist/index.html", import.meta.url)],
	"/pc/": ["text/html; charset=utf-8", new URL("pc/dist/index.html", import.meta.url)],
	"/": ["text/html; charset=utf-8", new URL("index.html", import.meta.url)],
	"/app.mjs": ["text/javascript", new URL("app.mjs", import.meta.url)],
	"/browser-search-worker.js": ["text/javascript", new URL("../dist/browser-search-worker.js", import.meta.url)],
	"/sdk.mjs": ["text/javascript", new URL("../dist/browser.js", import.meta.url)],
};

function pageAsset(path) {
	if (Object.hasOwn(content, path)) return content[path];
	if (!/^\/pc\/assets\/[A-Za-z0-9_-]+\.(js|css)$/.test(path)) return undefined;
	return [path.endsWith(".css") ? "text/css" : "text/javascript", new URL(`pc/dist${path.slice(3)}`, import.meta.url)];
}

function simulatedAgents(centerAddress) {
	const sessions = new Map();
	function get(id) {
		const session = sessions.get(id);
		if (!session) throw new Error("Demo Session unavailable");
		return session;
	}
	function snapshot(session) {
		return { id: session.id, status: session.status, revision: String(session.items.length) };
	}
	function message(session, role, text) {
		const id = `msg_${randomUUID()}`;
		const item = {
			object: "message",
			type: "message",
			id,
			role,
			status: "completed",
			content: [{ type: "text", text }],
		};
		if (role === "assistant") {
			session.events.emit("event", { type: "event_start", event: { id, type: "message" } });
			session.events.emit("event", {
				type: "event_delta",
				event_id: id,
				delta: { type: "content_delta", index: 0, content: { type: "text", text } },
			});
		}
		session.items.push(item);
		session.events.emit("event", item);
	}

	async function mcp(session, name, args) {
		const response = await fetch(`${centerAddress()}/v1/mcp`, {
			method: "POST",
			headers: { "Content-Type": "application/json", "X-Collab-Session": session.mcpToken },
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: randomUUID(),
				method: "tools/call",
				params: { name, arguments: args },
			}),
		});
		const { result } = await response.json();
		if (!response.ok || !result) throw new Error("Demo tool unavailable");
		if (result.isError) throw new Error(result.content?.[0]?.text ?? "Demo tool unavailable");
		return JSON.parse(result.content[0].text);
	}

	async function mobileFiles(session, text, platform) {
		const { tools } = await mcp(session, "list_device_tools", {});
		const listing = tools.find((tool) => tool.name === "list_files" && tool.deviceLabel === `${platform} 文件端`);
		const onDevice = (name) =>
			tools.find((tool) => tool.name === name && tool.toolId.split("/")[0] === listing?.toolId.split("/")[0]);
		const reader = onDevice("read_text");
		const writer = onDevice("write_text");
		if (!listing || !reader) return `${platform} 文件工具离线。你可以在原会话继续对话，手机重连后再操作。`;
		const invoke = (tool, args) => mcp(session, "invoke_device_tool", { toolId: tool.toolId, arguments: args });
		try {
			const { entries } = await invoke(listing, {});
			if (!entries.some((entry) => entry.name === "交接记录.txt" && !entry.directory)) {
				return "授权目录缺少交接记录.txt。";
			}
			const { text: record } = await invoke(reader, { path: "交接记录.txt" });
			if (text.includes("只读")) return `已读取 ${platform} 文件 交接记录.txt：\n${record}`;
			if (!writer) return `${platform} 授权目录当前只能读取。`;
			const path = text.match(/写回\s*[`「“]?(待办清单[\p{L}\p{N}_-]*\.md)/u)?.[1] ?? "待办清单.md";
			const lines = record
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter(Boolean);
			const content = ["# 待办清单", "", ...lines.map((line) => `- [ ] ${line}`), ""].join("\n");
			const saved = await invoke(writer, { path, text: content });
			return `已读取 ${platform} 文件 交接记录.txt，已写回 ${saved.path}（${saved.bytes} 字节）。\n${content}`;
		} catch (error) {
			return `${platform} 文件操作未完成。请查看工具状态后再操作。\n${error.message}`;
		}
	}

	async function answer(session, text) {
		if (/执行 iOS 文件|(?:iOS|iPhone).*?(?:文件|交接记录)/i.test(text)) return mobileFiles(session, text, "iOS");
		if (/执行安卓文件|手机上的交接记录|Android.*?(?:文件|交接记录)/.test(text))
			return mobileFiles(session, text, "Android");
		if (!text.includes("执行对账")) {
			const found = session.items.some(
				(item) => item.role === "assistant" && item.content[0].text.includes("未匹配回单"),
			);
			return found
				? "根据本会话记录，可以先补齐缺失回单，再核对金额和日期。"
				: "可以继续对话。发送「执行对账」或「执行安卓文件」可调用在线工具。";
		}
		const { tools } = await mcp(session, "list_device_tools", {});
		const filter = tools.find((tool) => tool.name === "read_page_filter");
		const ledger = tools.find((tool) => tool.name === "read_local_reconciliation");
		if (!filter || !ledger) return "有工具端离线。你可以根据当前会话的已有结果继续对话。";
		const args = await mcp(session, "invoke_device_tool", { toolId: filter.toolId, arguments: {} });
		const result = await mcp(session, "invoke_device_tool", { toolId: ledger.toolId, arguments: args });
		return `期间 ${args.period}。${result.unmatched} 笔付款未匹配回单。`;
	}
	return {
		async create(mcpToken) {
			const id = `sesn_${randomUUID()}`;
			const session = { id, status: "idle", mcpToken, items: [], events: new EventEmitter(), turn: 0 };
			sessions.set(id, session);
			return snapshot(session);
		},
		async get(id) {
			return snapshot(get(id));
		},
		async items(id, params) {
			const items = get(id).items;
			const offset = Number(params.get("page") ?? 0);
			return {
				data: items.slice(offset, offset + 3),
				next_page: offset + 3 < items.length ? String(offset + 3) : null,
			};
		},
		async send(id, text) {
			const session = get(id);
			const turn = ++session.turn;
			session.status = "running";
			message(session, "user", text);
			const finish = (reply) => {
				if (session.turn !== turn) return;
				session.status = "idle";
				message(session, "assistant", reply);
			};
			void answer(session, text).then(finish, () => finish("工具未完成。可以在本会话中继续对话。"));
		},
		async cancel(id) {
			const session = get(id);
			session.turn++;
			session.status = "idle";
		},
		async *watch(id, signal, ready) {
			const events = on(get(id).events, "event", { signal });
			try {
				await ready();
				for await (const [event] of events) yield event;
			} catch (error) {
				if (!signal.aborted) throw error;
			} finally {
				await events.return();
			}
		},
	};
}

export async function startDemo({
	databaseUrl,
	uiPort = 0,
	centerPort = 0,
	agents,
	groupName = "协同 SDK Demo",
	handleRequest,
}) {
	if (!databaseUrl) throw new Error("设置 COLLAB_DEMO_DATABASE_URL，使用独立的 PostgreSQL 测试库。");
	const userToken = randomUUID();
	let centerUrl;
	let uiUrl;
	let uiHost;
	let groupId;
	const admin = async (path, body) => {
		const reply = await fetch(`${centerUrl}/v1/admin${path}`, {
			method: body ? "POST" : "GET",
			headers: { Authorization: `Bearer ${userToken}`, "Content-Type": "application/json" },
			body: body ? JSON.stringify(body) : undefined,
		});
		if (!reply.ok) throw new Error(`Demo admin request failed: ${reply.status}`);
		if (reply.status !== 204) return (await reply.json()).data;
	};
	const groupPath = () => `/groups/${groupId}`;
	const pending = () =>
		admin(`${groupPath()}/invocations`).then((jobs) => jobs.filter((job) => job.status === "waiting_approval"));
	const approve = (id, allow = true) => admin(`${groupPath()}/invocations/${id}/approval`, { allow });
	const pendingDetails = async () => {
		const jobs = await pending();
		if (!jobs.length) return [];
		const devices = await admin(`${groupPath()}/devices`);
		return Promise.all(
			jobs.map(async (job) => {
				const detail = await admin(`${groupPath()}/invocations/${job.id}`);
				return {
					...job,
					deviceLabel: devices.find((device) => device.id === job.device_id)?.label,
					arguments: detail.arguments,
					workspace: detail.workspace,
					preview: detail.preview,
				};
			}),
		);
	};

	async function get(path, response) {
		if (path === "/config.json" || path === "/pending.json") {
			const value =
				path === "/config.json"
					? { centerUrl, groupId, upstream: agents?.kind === "agents-api" ? "Agents API" : "Managed Agents Demo" }
					: await pendingDetails();
			response.setHeader("Content-Type", "application/json");
			response.end(JSON.stringify(value));
			return true;
		}
		const asset = pageAsset(path);
		if (!asset) return false;
		const [type, file] = asset;
		response.setHeader("Content-Type", type);
		response.end(await readFile(file));
		return true;
	}

	const ui = createServer(async (request, response) => {
		try {
			response.setHeader("Cache-Control", "no-store");
			const path = request.url?.split("?")[0] ?? "";
			if (request.headers.host !== uiHost) {
				response.writeHead(421).end();
				return;
			}
			if (handleRequest && (await handleRequest(request, response, { path, uiUrl }))) return;
			if (request.method === "GET" && (await get(path, response))) return;
			const decision = /^\/(approve|deny)\/([a-f\d-]{36})$/i.exec(path);
			if (decision && request.method === "POST" && request.headers.origin === uiUrl) {
				await approve(decision[2], decision[1] === "approve");
				response.writeHead(204).end();
				return;
			}
			response.writeHead(404).end();
		} catch {
			response.writeHead(500).end("Demo request failed");
		}
	});
	await new Promise((resolve, reject) => {
		ui.once("error", reject);
		ui.listen(uiPort, "127.0.0.1", resolve);
	});
	uiHost = `127.0.0.1:${ui.address().port}`;
	uiUrl = `http://${uiHost}`;

	let center;
	async function stop() {
		try {
			await center?.close();
		} finally {
			await new Promise((resolve) => {
				ui.close(resolve);
				ui.closeAllConnections();
			});
		}
	}
	try {
		center = await createCollaborationCenter({
			databaseUrl,
			agents: agents ?? simulatedAgents(() => centerUrl),
			authenticateUser: async (token) => (token === userToken ? "collaboration-sdk-demo" : null),
			origins: [uiUrl],
			mcpSessionSecret: agents?.kind === "agents-api" ? undefined : randomUUID(),
			pollIntervalMs: 120,
		});
		const server = center.listen({ port: centerPort, hostname: "127.0.0.1" });
		if (!server.listening)
			await new Promise((resolve, reject) => {
				server.once("listening", resolve);
				server.once("error", reject);
			});
		centerUrl = `http://127.0.0.1:${server.address().port}`;
		groupId = (await admin("/groups", { name: groupName })).id;
		return {
			uiUrl,
			centerUrl,
			stop,
			pending,
			approve,
			makeCode: async (scopes) => (await admin(`${groupPath()}/invites`, { scopes })).code,
			deviceList: () => admin(`${groupPath()}/devices`),
			async otherGroupCode(scopes) {
				const { id } = await admin("/groups", { name: "隔离测试" });
				return (await admin(`/groups/${id}/invites`, { scopes })).code;
			},
		};
	} catch (error) {
		await stop();
		throw error;
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const baseUrl = process.env.COLLAB_AGENTS_BASE_URL;
	const apiKey = process.env.COLLAB_AGENTS_API_KEY;
	if (Boolean(baseUrl) !== Boolean(apiKey))
		throw new Error("Set both COLLAB_AGENTS_BASE_URL and COLLAB_AGENTS_API_KEY");
	const demo = await startDemo({
		databaseUrl: process.env.COLLAB_DEMO_DATABASE_URL,
		agents:
			baseUrl && apiKey
				? createOpenAiAgentsApi({
						baseUrl,
						apiKey,
						model: process.env.COLLAB_AGENTS_MODEL ?? "qwen3.8-max",
						instructions:
							process.env.COLLAB_AGENTS_INSTRUCTIONS ??
							"你是端云协同助手。用户请求设备文件操作时，使用目标设备提供的 function。没有可用工具时如实说明。",
					})
				: undefined,
		uiPort: Number(process.env.COLLAB_DEMO_UI_PORT ?? 8792),
		centerPort: Number(process.env.COLLAB_DEMO_CENTER_PORT ?? 8793),
	});
	for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void demo.stop());
	process.stdout.write(`PC Chat UI ${demo.uiUrl}/pc/ 配对码 ${await demo.makeCode(["chat"])}\n`);
	process.stdout.write(
		`iOS Chat UI ${demo.uiUrl}/pc/?device=ios · iOS 中心 ${demo.centerUrl} 配对码 ${await demo.makeCode(["tools"])}\n`,
	);
	process.stdout.write(`网页工具 ${demo.uiUrl}/?role=tools 配对码 ${await demo.makeCode(["tools"])}\n`);
	process.stdout.write(
		`Android 中心 http://10.0.2.2:${new URL(demo.centerUrl).port} 配对码 ${await demo.makeCode(["chat", "tools"])}\n`,
	);
	process.stdout.write(
		`Node.js 工具 COLLAB_CENTER_URL=${demo.centerUrl} COLLAB_PAIR_CODE=${await demo.makeCode(["tools"])}\n`,
	);
}
