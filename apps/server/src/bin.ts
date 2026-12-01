import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { startupPhase } from "./module/system-logging.ts";
import { logSystem } from "./utils/system-log.ts";

try {
	const config = await startupPhase("config", () => loadConfig());
	const app = await startupPhase("initialize", () => createApp(config));
	try {
		await startupPhase("listen", async () => {
			app.enableShutdownHooks(["SIGINT", "SIGTERM"]);
			await app.listen(config.port);
			const { port } = app.getHttpServer().address();
			logSystem("info", {
				component: "server",
				event: "server.ready",
				message: `服务已就绪 http://localhost:${port} gateway=${config.resolvedGateway} db=${config.database.driver}`,
				port,
			});
		});
	} catch (error) {
		await app.close();
		throw error;
	}
} catch {
	// 错误已经按启动阶段记录，等待标准流写完后以失败状态退出。
	process.exitCode = 1;
}
