import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createLocalTools, type LocalTools } from "./index.js";
import { LocalError, type LocalToolsOptions, message } from "./tools.js";

interface Settings extends LocalToolsOptions {
	port: number;
	origin: string;
	onCode: (code: string, port: number) => void;
}

function reply(res: ServerResponse, status: number, body: unknown) {
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
	});
	res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage) {
	const buffers: Buffer[] = [];
	let bytes = 0;
	for await (const chunk of req) {
		bytes += chunk.length;
		if (bytes > 1024 * 1024) throw new LocalError("本机请求过大。");
		buffers.push(chunk);
	}
	return JSON.parse(Buffer.concat(buffers).toString("utf8")) as unknown;
}

function same(expected: string, value: unknown) {
	if (!expected || typeof value !== "string") return false;
	const a = Buffer.from(expected);
	const b = Buffer.from(value);
	return a.length === b.length && timingSafeEqual(a, b);
}

function uiOperation(data: unknown) {
	return data && typeof data === "object" && "op" in data ? data.op : undefined;
}

function webOrigin(value: string) {
	const url = new URL(value);
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	if (
		(value !== url.origin && value !== url.origin + "/") ||
		!(url.protocol === "https:" || (local && url.protocol === "http:"))
	)
		throw new LocalError("请指定 WebUI 的 HTTPS Origin 或本机开发地址。");
	return url.origin;
}

export async function startLoopback(settings: Settings) {
	const origin = webOrigin(settings.origin);
	const options = { ...settings, serverOrigin: settings.serverOrigin ?? origin };
	let host: LocalTools | undefined = await createLocalTools(options);
	let code = "";
	let token = "";
	let attempts = 0;
	let port = settings.port;
	let closed = false;
	let timer: NodeJS.Timeout;

	function issue() {
		if (closed) return;
		clearTimeout(timer);
		code = String(randomInt(100000000)).padStart(8, "0");
		attempts = 0;
		settings.onCode(code, port);
		timer = setTimeout(issue, 300000).unref();
	}

	async function release() {
		clearTimeout(timer);
		token = "";
		code = "";
		const previous = host;
		host = undefined;
		await previous?.close();
		issue();
	}

	async function connect(data: unknown, res: ServerResponse) {
		if (!code || token) return reply(res, 403, { error: "请使用当前连接码。" });
		if (!data || typeof data !== "object" || !("code" in data) || !same(code, data.code)) {
			if (++attempts >= 5) issue();
			return reply(res, 403, { error: "连接码无效。" });
		}
		code = "";
		clearTimeout(timer);
		try {
			host ??= await createLocalTools(options);
			if (closed) return host.close();
			token = randomBytes(32).toString("base64url");
			timer = setTimeout(() => void release(), 1800000).unref();
			reply(res, 200, { token });
		} catch (error) {
			issue();
			throw error;
		}
	}

	function validate(req: IncomingMessage, res: ServerResponse) {
		if (req.headers.host !== "127.0.0.1:" + port || req.headers.origin !== origin)
			return reply(res, 403, { error: "来源未授权。" });
		res.setHeader("Access-Control-Allow-Origin", origin);
		res.setHeader("Vary", "Origin");
		if (req.url !== "/connect" && req.url !== "/rpc") return reply(res, 404, { error: "未知路径。" });
		if (req.method === "OPTIONS") {
			res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
			res.setHeader("Access-Control-Allow-Methods", "POST");
			res.setHeader("Access-Control-Allow-Private-Network", "true");
			return reply(res, 204, null);
		}
		if (req.method !== "POST" || !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? ""))
			return reply(res, 415, { error: "仅支持 JSON POST。" });
		return true;
	}

	async function handle(req: IncomingMessage, res: ServerResponse) {
		if (validate(req, res) !== true) return;
		const data = await body(req);
		if (req.url === "/connect") return connect(data, res);
		if (!token || !host || !same("Bearer " + token, req.headers.authorization))
			return reply(res, 401, { error: "本机连接已失效。" });
		timer.refresh();
		const op = uiOperation(data);
		if (op === "ping") return reply(res, 200, { data: null });
		if (op === "disconnect") {
			await release();
			return reply(res, 200, { data: null });
		}
		const active = host;
		const value = await active.request(data);
		if (active !== host) return reply(res, 401, { error: "本机连接已关闭。" });
		reply(res, 200, { data: value });
	}

	const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
		void handle(req, res).catch((error) => reply(res, 400, { error: message(error) }));
	});
	server.listen(port, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new LocalError("无法监听本机端口。");
	port = address.port;
	issue();
	return {
		port,
		async close() {
			closed = true;
			server.close();
			server.closeAllConnections();
			await release();
		},
	};
}
