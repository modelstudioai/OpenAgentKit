import { createLogger, format, transports } from "winston";
import { redactSecrets } from "../config.ts";

type Level = "info" | "warn" | "error";
export type SystemLogPlane = "control" | "runtime";

/** 调用方只提供固定摘要和经过业务校验的标识，不接受异常、请求或任意 metadata。 */
interface SystemEvent {
	component: string;
	event: string;
	message: string;
	plane?: SystemLogPlane;
	phase?: string;
	outcome?: string;
	operation_id?: string;
	error_code?: string;
	provider_status?: number;
	retryable?: boolean;
	port?: number;
}

export const systemLogger = createLogger({
	level: "info",
	format: format.combine(format.timestamp(), format.json()),
	transports: [new transports.Console({ stderrLevels: ["warn", "error"] })],
});

// 同一异常可能经过 Gateway、Service 和 HTTP/SSE；弱引用不延长错误对象的生命周期。
const reported = new WeakSet<object>();

export function wasSystemErrorReported(error: unknown): boolean {
	return typeof error === "object" && error !== null && reported.has(error);
}

export function markSystemErrorReported(error: unknown): void {
	if (typeof error === "object" && error !== null) reported.add(error);
}

export function logSystem(level: Level, record: SystemEvent, error?: unknown): void {
	systemLogger.log({
		level,
		component: record.component,
		event: record.event,
		message: redactSecrets(record.message),
		plane: record.plane,
		phase: record.phase,
		outcome: record.outcome,
		operation_id: record.operation_id,
		error_code: record.error_code && redactSecrets(record.error_code),
		provider_status: record.provider_status,
		retryable: record.retryable,
		port: record.port,
	});
	markSystemErrorReported(error);
}
