import { once } from "node:events";
import { access, mkdir } from "node:fs/promises";
import { createServer, type RequestListener, type Server } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ExpressAdapter } from "@nestjs/platform-express";
import { createApp } from "./app.ts";
import { redactSecrets } from "./config.ts";
import { readWorkstationLaunch, workstationSettings } from "./module/workstation-settings.ts";
import { CatalogService } from "./service/shared/catalog.ts";
import { WorkstationAccess } from "./utils/workstation-access.ts";

const LOOPBACK = "127.0.0.1";
const WORKSTATION_API_PATH = /^\/(?:api\/personal\/|api\/kit\/(?!auth\/)|api\/config$|api\/branding\/logo$|healthz$)/;
const API_OR_DOCS_PATH = /^\/(?:api(?:\/|$)|openapi\.json$|docs(?:\/|$))/;

async function bind(server: Server, port: number) {
	server.listen(port, LOOPBACK);
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Kit 未获得本地监听地址");
	return new URL(`http://${LOOPBACK}:${address.port}/`);
}

async function staticSite(directory: string): Promise<RequestListener> {
	await access(join(directory, "index.html"));
	const adapter = new ExpressAdapter();
	adapter.getInstance().disable("x-powered-by");
	adapter.useStaticAssets(directory, { dotfiles: "deny", redirect: false });
	adapter.use((_request: Parameters<RequestListener>[0], response: Parameters<RequestListener>[1]) => {
		response.writeHead(404).end();
	});
	return adapter.getInstance();
}

function routeRequests(origin: URL, site: RequestListener, api: RequestListener): RequestListener {
	return (request, response) => {
		if (request.headers.host !== origin.host || (request.headers.origin && request.headers.origin !== origin.origin)) {
			response.writeHead(403).end();
			return;
		}
		const path = request.url?.split("?", 1)[0] ?? "/";
		if (WORKSTATION_API_PATH.test(path)) {
			api(request, response);
		} else if (API_OR_DOCS_PATH.test(path)) {
			response.writeHead(404).end();
		} else {
			if (request.method === "GET" && /^\/(?:plaza|usage|chat(?:\/[^/]+){1,2})\/?$/.test(path))
				request.url = "/index.html";
			site(request, response);
		}
	};
}

async function main() {
	const settingsPath = process.argv[2];
	const webPort = Number(process.argv[3]);
	if (!settingsPath || !Number.isInteger(webPort) || webPort < 0 || webPort > 65_535) {
		throw new Error("需要提供 Kit 配置目录和 Web 端口");
	}
	const directory = resolve(settingsPath);
	let app: Awaited<ReturnType<typeof createApp>> | undefined;
	const web = createServer();
	const close = async () => {
		process.stdin.pause();
		web.close();
		web.closeAllConnections();
		await app?.close();
	};
	try {
		// 同一配置目录的每次启动使用同一 Web 端口，在初始化 SQLite 前取得监听权。
		const webUrl = await bind(web, webPort);
		await mkdir(directory, { recursive: true, mode: 0o700 });
		const launch = await readWorkstationLaunch();
		const { config, connection, agentId } = await workstationSettings(directory, launch);
		const workstation = new WorkstationAccess(webUrl.origin, connection);
		app = await createApp(config, { workstation });
		if (agentId) await app.get(CatalogService).usePersonalAgent(agentId);
		const api: RequestListener = app.getHttpAdapter().getInstance();
		const site = await staticSite(fileURLToPath(new URL("../../../sites/workstation", import.meta.url)));
		web.on("request", routeRequests(webUrl, site, api));
		let stopping = false;
		const stop = () => {
			if (stopping) return;
			stopping = true;
			void close().catch(() => {
				process.exitCode = 1;
			});
		};
		process.once("SIGINT", stop);
		process.once("SIGTERM", stop);
		process.stdin.once("end", stop);
		process.stdin.resume();
		process.stdout.write(`KIT_WEB_READY ${JSON.stringify({ web: webUrl.href, launch: workstation.launchUrl() })}\n`);
		if (process.stdin.readableEnded) stop();
	} catch (error) {
		await close();
		throw error;
	}
}

try {
	await main();
} catch (error) {
	console.error(redactSecrets(error instanceof Error ? error.message : "工作台启动失败"));
	process.exitCode = 1;
}
