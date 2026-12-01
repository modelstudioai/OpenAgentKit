import { type ChildProcess, execFile, spawn } from "node:child_process";
import { win32 } from "node:path";
import { errorCode, ToolError } from "../../core/errors.ts";
import { maxResultBytes } from "../../core/filesystem.ts";

export interface BashResult {
	stdout: string;
	stderr: string;
	exit_code: number | null;
	signal: string | null;
	truncated: boolean;
}

interface ForegroundCommand {
	executable: string;
	args: string[];
	cwd: string;
	env: NodeJS.ProcessEnv;
	signal: AbortSignal;
	timeoutMs: number;
}

export function killPosixGroup(child: ChildProcess) {
	if (child.pid === undefined) return;
	try {
		process.kill(-child.pid, "SIGKILL");
	} catch {
		// 进程组可能已经退出；若直接子进程仍存活，单独终止它。
		if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
	}
}

async function killWindowsTree(child: ChildProcess) {
	if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
	const systemRoot = process.env.SystemRoot;
	if (systemRoot && win32.isAbsolute(systemRoot)) {
		const taskkill = win32.join(systemRoot, "System32", "taskkill.exe");
		await new Promise<void>((done) => {
			execFile(taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 2000 }, () => done());
		});
	}
	if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}

export async function runForeground(input: ForegroundCommand): Promise<BashResult> {
	const { signal } = input;
	if (signal.aborted) throw new ToolError("cancelled");
	const windows = process.platform === "win32";
	const child = spawn(input.executable, input.args, {
		cwd: input.cwd,
		env: input.env,
		stdio: ["ignore", "pipe", "pipe"],
		detached: !windows,
		windowsHide: true,
	});

	let remaining = maxResultBytes;
	let truncated = false;
	function capture(chunks: Buffer[], chunk: Buffer) {
		const size = Math.min(chunk.length, remaining);
		if (size < chunk.length) truncated = true;
		if (!size) return;
		chunks.push(chunk.subarray(0, size));
		remaining -= size;
	}
	const stdout: Buffer[] = [];
	const stderr: Buffer[] = [];
	child.stdout.on("data", (chunk: Buffer) => capture(stdout, chunk));
	child.stderr.on("data", (chunk: Buffer) => capture(stderr, chunk));

	let treeTermination: Promise<void> | undefined;
	let failure: ToolError | undefined;
	function stop(reason: "cancelled" | "timeout") {
		if (failure) return;
		failure = new ToolError(reason);
		if (windows) treeTermination = killWindowsTree(child);
		else killPosixGroup(child);
		// 某个派生进程即使还持有管道，也不能阻止超时或取消返回。
		child.stdout.destroy();
		child.stderr.destroy();
	}
	const onAbort = () => stop("cancelled");
	const timer = setTimeout(() => stop("timeout"), input.timeoutMs);
	try {
		const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
			child.once("error", (error) => reject(new ToolError(errorCode(error))));
			// 仅支持前台任务；shell 退出时回收同组仍在运行的后台子进程。
			if (!windows) child.once("exit", () => killPosixGroup(child));
			child.once("close", (code, signal) => resolve({ code, signal }));
		});
		signal.addEventListener("abort", onAbort, { once: true });
		if (signal.aborted) onAbort();
		const exit = await closed;
		if (failure) throw failure;
		return {
			stdout: Buffer.concat(stdout).toString("utf8"),
			stderr: Buffer.concat(stderr).toString("utf8"),
			exit_code: exit.code,
			signal: exit.signal,
			truncated,
		};
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", onAbort);
		await treeTermination;
	}
}
