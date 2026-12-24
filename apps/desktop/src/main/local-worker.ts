import { createLocalTools } from "@openagentkit/local-tools";

// 由主进程创建并传入已授权的配置。网页只能提交工具请求，不能直接配置执行进程。
const port = process.parentPort;
let runtime: Promise<Awaited<ReturnType<typeof createLocalTools>>> | undefined;

port.on("message", async ({ data }) => {
	if (data.close) {
		try {
			await (await runtime)?.close();
		} finally {
			process.exit(0);
		}
	}
	if (!runtime && data.settings) {
		runtime = Promise.resolve().then(() => createLocalTools(data.settings));
		void runtime.catch(() => {});
		return;
	}
	try {
		if (!runtime) throw new Error("尚未连接");
		const value = await (await runtime).request(data.input);
		port.postMessage({ id: data.id, data: value });
	} catch {
		port.postMessage({ id: data.id, error: true });
	}
});
