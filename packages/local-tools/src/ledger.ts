import { lstat, mkdir, open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { failure, LocalError, type Result, sha } from "./tools.js";

interface Call {
	session_thread_id?: string;
	call_id: string;
	request_event_id: string;
	name: string;
	arguments: Record<string, unknown>;
}

function requestKey(origin: string, session: string, call: Call, thread?: string) {
	return sha(JSON.stringify([origin, session, thread, call.request_event_id, call.call_id]));
}

async function occupied(file: string) {
	try {
		await lstat(file);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw new LocalError("无法核对旧调用记录，已阻止执行。");
	}
}

async function previousResult(file: string, digest: string) {
	const previous = await readFile(file, "utf8")
		.then((body) => JSON.parse(body))
		.catch(() => null);
	if (previous?.digest === digest && ["succeeded", "failed"].includes(previous?.state))
		return failure("本次调用已处理，回执正文未保存，禁止重复执行。");
	return failure("本次调用正在执行或结果未知，请在本机核对，禁止重复执行。");
}

export class Ledger {
	private readonly results = new Map<string, { digest: string; result: Result }>();

	constructor(
		private readonly dir: string,
		private readonly origin: string,
	) {}

	// 回执正文仅供原绑定复用。磁盘上的执行记录继续阻止其他绑定重跑同一调用。
	discardResults() {
		this.results.clear();
	}

	async once(session: string, call: Call, run: () => Promise<Result>, signal: AbortSignal) {
		const thread = call.session_thread_id ?? "thrd_main";
		const key = requestKey(this.origin, session, call, thread);
		const digest = sha(
			JSON.stringify([call.name, call.arguments], (_key, value: unknown) =>
				value && typeof value === "object" && !Array.isArray(value)
					? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
					: value,
			),
		);
		const existing = this.results.get(key);
		if (existing) return existing.digest === digest ? existing.result : failure("调用参数已变更，禁止重复执行。");
		await mkdir(this.dir, { mode: 0o700, recursive: true });
		if (!(await lstat(this.dir)).isDirectory()) throw new LocalError("本地调用记录目录不可用。");
		// 旧宿主曾将缺省主线程单独存为 null。既有占位一律保留，不迁移也不重放结果。
		if (thread === "thrd_main" && (await occupied(join(this.dir, `${requestKey(this.origin, session, call)}.json`))))
			return failure("旧绑定中的调用已执行或结果未知，请在本机核对，禁止重复执行。");
		const file = join(this.dir, `${key}.json`);
		const handle = await open(file, "wx", 0o600).catch((error: NodeJS.ErrnoException) => {
			if (error.code === "EEXIST") return null;
			throw new LocalError("无法保存本地调用记录，已阻止执行。");
		});
		if (!handle) return previousResult(file, digest);
		try {
			// wx 占位同时防止 CLI 和 Electron 重复启动。崩溃、掉电或不完整记录一律不自动重试。
			await handle.writeFile(JSON.stringify({ digest, state: "executing" }));
			await handle.sync();
			signal.throwIfAborted();
			const result = await run();
			if (!signal.aborted) {
				await handle.truncate(0);
				await handle.write(JSON.stringify({ digest, state: result.is_error ? "failed" : "succeeded" }), 0);
				await handle.sync();
				if (this.results.size >= 128) this.results.delete(this.results.keys().next().value ?? "");
				this.results.set(key, { digest, result });
			}
			return result;
		} finally {
			await handle.close();
		}
	}
}
