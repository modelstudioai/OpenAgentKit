import { Writable } from "node:stream";
import { transports } from "winston";
import { systemLogger } from "../../src/utils/system-log.ts";

/** 读取 Winston 完成格式化后交给 transport 的 JSON。 */
export function captureSystemLogs() {
	const entries: Array<Record<string, unknown>> = [];
	const stream = new Writable({
		write(chunk, _encoding, callback) {
			entries.push(JSON.parse(chunk.toString("utf8")));
			callback();
		},
	});
	const transport = new transports.Stream({ stream });
	systemLogger.add(transport);
	return {
		entries,
		restore() {
			systemLogger.remove(transport);
			stream.end();
		},
	};
}
