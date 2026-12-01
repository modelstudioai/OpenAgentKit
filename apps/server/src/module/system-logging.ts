import { AsyncLocalStorage } from "node:async_hooks";
import type { LoggerService } from "@nestjs/common";
import { WinstonModule } from "nest-winston";
import { logSystem, systemLogger, wasSystemErrorReported } from "../utils/system-log.ts";

const startupMessages = {
	config: "服务配置加载失败",
	database: "数据库连接或初始化失败",
	initialize: "Nest 应用初始化失败",
	listen: "HTTP 服务监听失败",
};
type StartupPhase = keyof typeof startupMessages;
const startup = new AsyncLocalStorage<{ phase: StartupPhase; active: boolean }>();
const configFields =
	/^(KIT_(?:GATEWAY|AUTH_MODE|ADMIN_TOKENS|DB_DRIVER|DATABASE_URL|QUOTA_DEFAULT_MONTHLY|KEYCLOAK_USERS_URL|OIDC_ISSUER|OIDC_CLIENT_ID))\b/;
const systemCodes = new Set([
	"EADDRINUSE",
	"EACCES",
	"ECONNREFUSED",
	"ENOTFOUND",
	"ETIMEDOUT",
	"ENOSPC",
	"ENOENT",
	"ENOTDIR",
	"ERR_SOCKET_BAD_PORT",
	"ER_ACCESS_DENIED_ERROR",
	"28P01",
	"3D000",
]);

function startupCode(phase: StartupPhase, error: unknown) {
	if (error instanceof Error) {
		const code = "code" in error ? error.code : undefined;
		if (typeof code === "string" && systemCodes.has(code)) return code;
		if (phase === "config") return configFields.exec(error.message)?.[1] ?? "invalid_config";
	}
	return `${phase}_failed`;
}

export async function startupPhase<T>(phase: StartupPhase, run: () => T | Promise<T>): Promise<T> {
	const scope = { phase, active: true };
	return startup.run(scope, async () => {
		try {
			return await run();
		} catch (error) {
			if (!wasSystemErrorReported(error)) {
				logSystem(
					"error",
					{
						component: phase === "database" ? "database" : "server",
						event: "server.start_failed",
						message: startupMessages[phase],
						phase,
						error_code: startupCode(phase, error),
					},
					error,
				);
			}
			throw error;
		} finally {
			scope.active = false;
		}
	});
}

const adapter = WinstonModule.createLogger({ instance: systemLogger });
const routineInfo = new Set(["RoutesResolver", "RouterExplorer", "InstanceLoader", "NestFactory", "NestApplication"]);

/** Nest 的错误参数可能含有完整 Error 和请求，交给适配器前先投影为安全事件。 */
export const nestSystemLogger: LoggerService = {
	log(_message: unknown, context?: string) {
		if (context && routineInfo.has(context)) return;
		adapter.log({ component: "nest", event: "nest.info", message: "Nest 框架通知" });
	},
	warn() {
		adapter.warn({ component: "nest", event: "nest.warning", message: "Nest 框架告警" });
	},
	error(error: unknown, ...args: unknown[]) {
		const context = args.at(-1);
		const scope = startup.getStore();
		// 这两处 Nest 会在转抛同一启动故障前自行打印（listen 甚至只传字符串）。
		if (
			scope?.active &&
			(context === "ExceptionHandler" || (scope.phase === "listen" && context === "NestApplication"))
		)
			return;
		if (!wasSystemErrorReported(error)) {
			logSystem("error", { component: "nest", event: "nest.error", message: "Nest 框架错误" }, error);
		}
	},
	fatal(error: unknown) {
		this.error(error);
	},
};
