import { Journal } from "./journal.js";
import { ensure, identity, post, text, workerOrigin } from "./protocol.js";

/**
 * 建立宿主私有的应用连接，不启动执行器。邀请范围只是授权上限。
 * 宿主在启动领单前打开连接，持有同一实例锁，停止领单后才可发送空就绪心跳。
 * 恢复时沿用原始设备身份。执行目录由首次启动执行循环绑定，连接不能改写该绑定。
 */
export async function connectDeviceApplication(options: { url: string; state: string; code?: string }) {
	const origin = workerOrigin(options.url);
	const stop = new AbortController();
	const journal = new Journal(undefined, options.state);
	try {
		let saved = journal.load(origin);
		if (saved) ensure(!options.code, "already_paired");
		else {
			ensure(text(options.code), "pairing_required");
			const result = await post(origin, "pair", { code: options.code }, stop.signal);
			identity(result);
			journal.save(origin, result);
			saved = result;
		}
		const { deviceId, scope, token } = saved;
		return {
			deviceId,
			scope,
			async idleHeartbeat() {
				const result = (await post(origin, "heartbeat", { ready: [] }, stop.signal, token)) as { cancelled?: unknown };
				ensure(result?.cancelled === false, "invalid_heartbeat");
			},
			exchange(input: unknown) {
				return post(origin, "exchange", { input }, stop.signal, token);
			},
			close() {
				stop.abort();
			},
		};
	} finally {
		journal.close();
	}
}
