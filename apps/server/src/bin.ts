import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openKitServices } from "./services/index.ts";

const config = loadConfig();
const services = await openKitServices(config);
const app = createApp(services);

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
	console.warn(
		`[kit-server] http://localhost:${info.port} gateway=${config.resolvedGateway} db=${config.database.driver} data=${config.dataDir}`,
	);
});
let closing: Promise<void> | undefined;
function closeServices() {
	closing ??= services.close();
	return closing;
}
server.once("close", () => {
	void closeServices().catch(() => console.error("[kit-server] 关闭本机任务或数据库连接失败"));
});
function shutdown() {
	server.close();
	void closeServices().then(
		() => process.exit(0),
		() => process.exit(1),
	);
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
