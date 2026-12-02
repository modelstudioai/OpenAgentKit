import { Worker } from "node:worker_threads";
import { ToolError } from "../../file-tools/errors.js";
import type { ToolResult } from "./types.js";

async function receiveResult<Output>(entry: URL, data: unknown, signal: AbortSignal) {
	signal.throwIfAborted();
	const worker = new Worker(entry, { workerData: data, execArgv: [] });
	let onAbort: (() => void) | undefined;
	try {
		const result = await new Promise<ToolResult<Output>>((resolve, reject) => {
			onAbort = () => reject(signal.reason);
			signal.addEventListener("abort", onAbort, { once: true });
			worker.once("message", resolve);
			worker.once("error", reject);
			worker.once("exit", () => reject(new ToolError("io_error")));
			if (signal.aborted) onAbort();
		});
		if (!result.ok) throw new ToolError(result.error.code);
		return result.data;
	} finally {
		if (onAbort) signal.removeEventListener("abort", onAbort);
		await worker.terminate().catch(() => undefined);
	}
}

export async function runWorker<Output>(entry: URL, data: unknown, signal: AbortSignal, timeoutMs: number) {
	const deadline = AbortSignal.timeout(timeoutMs);
	const bounded = AbortSignal.any([signal, deadline]);
	try {
		const result = await receiveResult<Output>(entry, data, bounded);
		bounded.throwIfAborted();
		return result;
	} catch (error) {
		if (!signal.aborted && deadline.aborted) throw new ToolError("timeout");
		throw error;
	}
}
