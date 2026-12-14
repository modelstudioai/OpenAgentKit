import { fileURLToPath } from "node:url";
import { requireManagementPath, runAccountCommand } from "./account-command.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import {
	isMissingLoaderModule,
	isRepoServerEntry,
	rejectPlaceholderAdminTokenUnlessDevelopment,
} from "./monorepo-env.ts";
import { loadAuthBaseline } from "./service/shared/auth-baseline.ts";
import { openDatabaseConnection } from "./store/connect.ts";

type EnvLoader = {
	loadProductionEnv(options: { root: string; env: NodeJS.ProcessEnv }): { env: NodeJS.ProcessEnv };
};

/**
 * 仓库内 apps/server 入口合并项目配置和 .env.production，不复制旧 .env，也不跟随壳层 KIT_ENV。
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

const env = await loadMonorepoEnv();
const config = loadConfig(env);
if (process.argv[2] === "auth-cleanup") {
	if (process.argv.length !== 4 || process.argv[3] !== "--approve=048-to-049" || process.stdin.isTTY)
		throw new Error("须从统一升级工具确认清理");
	let evidence = "";
	for await (const chunk of process.stdin) {
		evidence += chunk;
		if (evidence.length > 2048) throw new Error("升级记录过长");
	}
	const record = JSON.parse(evidence);
	for (const item of [
		"backup",
		"restore",
		"admins",
		"scripts",
		"clients",
		"groups",
		"offline",
		"dependencies",
		"ownership",
		"approval",
	]) {
		if (typeof record[item] !== "string" || !record[item].trim()) throw new Error("缺少升级复核记录 " + item);
	}
	const db = await openDatabaseConnection(config, "approved-cleanup");
	try {
		await loadAuthBaseline(db, config);
	} finally {
		await db.close();
	}
} else if (process.argv[2] === "accounts") {
	try {
		await runAccountCommand(config, process.argv.slice(3));
	} catch (error) {
		console.error(
			error instanceof Error && error.name === "KitError" ? error.message : "账号维护失败，请核对参数及目标库",
		);
		process.exitCode = 1;
	}
} else {
	if (env.KIT_ENV?.trim() !== "development") await requireManagementPath(config);
	const app = await createApp(config);
	app.enableShutdownHooks(["SIGINT", "SIGTERM"]);
	try {
		await app.listen(config.port);
		const { port } = app.getHttpServer().address();
		console.warn(
			`[kit-server] http://localhost:${port} gateway=${config.resolvedGateway} db=${config.database.driver} data=${config.dataDir}`,
		);
	} catch (error) {
		await app.close();
		throw error;
	}
}
