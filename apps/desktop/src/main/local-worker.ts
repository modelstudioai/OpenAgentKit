import { createLocalTools } from "@openagentkit/local-tools";
import { desktopCatalog } from "./skydive-tools.ts";

// 由主进程创建并传入已授权的配置。网页只能提交工具请求，不能直接配置执行进程。
const port = process.parentPort;
let runtime: Promise<Awaited<ReturnType<typeof createLocalTools>>> | undefined;

let next = 0;
const pending = new Map<number, (value: unknown) => void>();
let activeSession: string | undefined;
const stopTicket = (ticket: number) => () => port.postMessage({ abort: ticket });
const hostTools = desktopCatalog(
	(kind, text, signal) =>
		new Promise((resolve, reject) => {
			const ticket = ++next;
			const cancel = stopTicket(ticket);
			const abort = () => {
				pending.delete(ticket);
				cancel();
				reject(Error("桌面任务已中止"));
			};
			if (signal.aborted) return abort();
			signal.addEventListener("abort", abort, { once: true });
			pending.set(ticket, (value) => {
				pending.delete(ticket);
				signal.removeEventListener("abort", abort);
				if (value === undefined) reject(Error("未取得桌面结果"));
				else if (kind === "task" && value && typeof value === "object" && "task_id" in value)
					resolve({ value, cancel });
				else resolve({ value });
			});
			port.postMessage({ ticket, kind, text, session: activeSession });
		}),
);
port.on("message", async ({ data }) => {
	if (data.ticket) {
		pending.get(data.ticket)?.(data.result);
		return;
	}
	if (data.close) {
		try {
			await (await runtime)?.close();
		} finally {
			process.exit(0);
		}
	}
	if (!runtime && data.settings) {
		runtime = Promise.resolve().then(() =>
			createLocalTools({ ...data.settings, hostTools: data.settings.skydive ? hostTools : undefined }),
		);
		void runtime.catch(() => {});
		return;
	}
	try {
		if (!runtime) throw new Error("尚未连接");
		const value = await (await runtime).request(data.input);
		if (data.input?.op === "bind") activeSession = data.input.sessionId;
		port.postMessage({ id: data.id, data: value });
	} catch {
		port.postMessage({ id: data.id, error: true });
	}
});
