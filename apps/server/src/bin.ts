import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { loadConfig, redactSecrets } from "./config.ts";
import {
	isMissingLoaderModule,
	isRepoServerEntry,
	rejectPlaceholderAdminTokenUnlessDevelopment,
} from "./monorepo-env.ts";
import { openKitServices } from "./services/index.ts";
import { ensureWebhookSigningSecret, readWebhookSettings } from "./services/webhook-endpoint.ts";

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
const savedWebhook = readWebhookSettings(config.dataDir);
if (!config.webhookPublicUrl && savedWebhook.status !== "error" && savedWebhook.publicUrl) {
	console.error("[kit-server] 数据目录里的回调地址已忽略，请改用 KIT_WEBHOOK_PUBLIC_URL");
}
if (config.sessionMessageSyncMode === "stream" && startupEnv.KIT_WEBHOOK_PUBLIC_URL?.trim()) {
	console.error(
		"[kit-server] 当前是 stream 模式，已忽略 KIT_WEBHOOK_PUBLIC_URL。公网回调请设置 KIT_SESSION_MESSAGE_SYNC_MODE=webhook",
	);
}
const webhookPublicUrl = config.webhookPublicUrl;
if (config.sessionMessageSyncMode === "webhook" && webhookPublicUrl && !config.webhookSigningSecret) {
	if (!config.bailian) {
		console.error("[kit-server] 已有回调对外入口，但缺少百炼凭据，终态回调未启用");
	} else {
		try {
			config.webhookSigningSecret = await ensureWebhookSigningSecret({
				dataDir: config.dataDir,
				publicUrl: webhookPublicUrl,
				credentials: config.bailian,
			});
			config.webhookPublicUrl = webhookPublicUrl;
			config.sessionMessageSync = true;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			console.error("[kit-server] 终态回调未启用", redactSecrets(message));
		}
	}
}
const services = await openKitServices(config);
const app = createApp(services);

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
	console.warn(
		`[kit-server] http://localhost:${info.port} gateway=${config.resolvedGateway} db=${config.database.driver} data=${config.dataDir}`,
	);
	void services.scheduler?.start().catch((error: unknown) => {
		const message = error instanceof Error ? error.message : String(error);
		console.error("[kit-server] 会话消息调度启动失败", redactSecrets(message));
		server.close();
	});
});
server.once("close", () => {
	void services.close().catch(() => console.error("[kit-server] 关闭数据库连接失败"));
});
