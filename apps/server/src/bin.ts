import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { isMissingLoaderModule, rejectPlaceholderAdminToken } from "./monorepo-env.ts";
import { openKitServices } from "./services/index.ts";

type EnvLoader = {
	loadProductionEnv(options: { root: string; env: NodeJS.ProcessEnv }): { env: NodeJS.ProcessEnv };
};

/**
 * 仓库内生产入口读取 .env.production，不复制旧 .env，也不跟随壳层 KIT_ENV。
 * KIT_ENV_FILE=off 或父进程已装入环境时不再读取。发行包没有 scripts/ 时沿用平台环境。
 */
async function loadMonorepoEnv() {
	if (process.env.KIT_ENV_FILE === "off" || process.env.KIT_ENV_LOADED === "1") return;
	const loaderUrl = new URL("../../../scripts/load-env.mjs", import.meta.url);
	try {
		const loader = (await import(loaderUrl.href)) as EnvLoader;
		const root = fileURLToPath(new URL("../../..", import.meta.url));
		const loaded = loader.loadProductionEnv({ root, env: process.env });
		Object.assign(process.env, loaded.env);
	} catch (error) {
		if (!isMissingLoaderModule(error, loaderUrl)) throw error;
		rejectPlaceholderAdminToken(process.env);
	}
}

await loadMonorepoEnv();
const config = loadConfig();
const services = await openKitServices(config);
const app = createApp(services);

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
	console.warn(
		`[kit-server] http://localhost:${info.port} gateway=${config.resolvedGateway} db=${config.database.driver} data=${config.dataDir}`,
	);
});
server.once("close", () => {
	void services.close().catch(() => console.error("[kit-server] 关闭数据库连接失败"));
});
