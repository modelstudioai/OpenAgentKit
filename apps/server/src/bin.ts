import { fileURLToPath } from "node:url";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import {
	isMissingLoaderModule,
	isRepoServerEntry,
	rejectPlaceholderAdminTokenUnlessDevelopment,
} from "./monorepo-env.ts";
import { prepareWebhookEndpoint } from "./startup/webhook-endpoint.ts";

type EnvLoader = {
	loadProductionEnv(options: { root: string; env: NodeJS.ProcessEnv }): { env: NodeJS.ProcessEnv };
};

/**
 * 仓库内 apps/server 入口读取 .env.production，不复制旧 .env，也不跟随壳层 KIT_ENV。
 * 结果只传给 loadConfig，不写回 process.env。
 * KIT_ENV_FILE=off、父进程已装入，或入口不在 apps/server 时，只使用当前进程环境。
 * 除 KIT_ENV=development 外，占位令牌 change-me 一律拒绝。
 */
async function loadMonorepoEnv(): Promise<NodeJS.ProcessEnv> {
	const source = process.env;
	const binPath = fileURLToPath(import.meta.url);
	const root = fileURLToPath(new URL("../../..", import.meta.url));
	if (source.KIT_ENV_FILE === "off" || source.KIT_ENV_LOADED === "1" || !isRepoServerEntry(binPath, root)) {
		rejectPlaceholderAdminTokenUnlessDevelopment(source);
		return source;
	}
	const loaderUrl = new URL("../../../scripts/load-env.mjs", import.meta.url);
	try {
		const loader = (await import(loaderUrl.href)) as EnvLoader;
		return loader.loadProductionEnv({ root, env: source }).env;
	} catch (error) {
		if (!isMissingLoaderModule(error, loaderUrl)) throw error;
		rejectPlaceholderAdminTokenUnlessDevelopment(source);
		return source;
	}
}

const startupEnv = await loadMonorepoEnv();
const config = loadConfig(startupEnv);
await prepareWebhookEndpoint(config, startupEnv);
const app = await createApp(config);
app.enableShutdownHooks(["SIGINT", "SIGTERM"]);
try {
	await app.listen(config.port);
	const { port } = app.getHttpServer().address();
	console.warn(
		`[kit-server] http://localhost:${port} gateway=${config.resolvedGateway} db=${config.database.driver} data=${config.dataDir}`,
	);
	if (!startupEnv.KIT_MONGODB_URL?.trim()) {
		console.warn("[kit-server] 未设置 KIT_MONGODB_URL，消息正文写入本机 MongoDB。不回写请设为 off");
	}
} catch (error) {
	await app.close();
	throw error;
}
