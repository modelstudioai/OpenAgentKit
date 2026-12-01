import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { ToolError } from "../../core/errors.ts";
import { maxResultBytes } from "../../core/filesystem.ts";
import { workspaceBashAvailable } from "./isolation.ts";
import { createJobOwner } from "./job-owner.ts";
import type { JobCommand, JobNotice } from "./job-worker.ts";

export interface LocalBashJob {
	job_id: string;
	command: string;
	cwd: string;
	status: "starting" | "running" | "exited" | "stopped" | "failed";
	url?: string;
	exit_code?: number | null;
	error_tail?: string;
}

export interface LocalBashJobLogs {
	job: LocalBashJob;
	stdout: string;
	stderr: string;
	truncated: boolean;
}

/** One registry per host-authorized session and workspace selection. */
export interface BashJobs {
	list(): LocalBashJob[];
	logs(jobId: string): LocalBashJobLogs;
	stop(jobId: string): Promise<LocalBashJob>;
	close(): Promise<void>;
}

const manager = new WeakMap<BashJobs, (input: JobCommand, signal: AbortSignal) => Promise<LocalBashJob>>();
const workspace = new WeakMap<BashJobs, string>();

export function assertJobWorkspace(jobs: BashJobs, root: string) {
	if (!manager.has(jobs) || (workspace.has(jobs) && workspace.get(jobs) !== root))
		throw new ToolError("permission_denied");
}

const workerFile = fileURLToPath(
	new URL(import.meta.url.endsWith(".ts") ? "./job-worker.ts" : "./bash-job-worker.js", import.meta.url),
);
let totalRunning = 0;

function tail() {
	const limit = maxResultBytes / 2;
	let bytes = Buffer.alloc(0);
	let truncated = false;
	return {
		append(chunk: Buffer) {
			const skip = Math.max(0, bytes.length + chunk.length - limit);
			truncated ||= skip > 0;
			bytes = Buffer.concat([bytes.subarray(skip), chunk.subarray(Math.max(0, skip - bytes.length))]);
		},
		text(last = limit) {
			// Invalid input decodes to replacement characters; bound the encoded result too.
			const encoded = Buffer.from(bytes.subarray(-last).toString("utf8"));
			let start = Math.max(0, encoded.length - last);
			while (start < encoded.length && (encoded[start]! & 0xc0) === 0x80) start++;
			if (last === limit && start) truncated = true;
			return encoded.subarray(start).toString("utf8");
		},
		truncated: () => truncated,
	};
}

interface Entry {
	view: LocalBashJob;
	port?: number;
	stdout: ReturnType<typeof tail>;
	stderr: ReturnType<typeof tail>;
	stopping: boolean;
	stop(): void;
	ready: Promise<void>;
	done: Promise<void>;
}

function active(entry: Entry) {
	return entry.view.status === "starting" || entry.view.status === "running";
}

function checkDuplicate(running: Entry[], input: JobCommand) {
	const match = running.find(({ view }) => view.cwd === input.cwd && view.command === input.command);
	if (match) {
		if (match.stopping || (input.port && match.port && input.port !== match.port)) throw new ToolError("conflict");
		if (input.port && match.view.url && Number(new URL(match.view.url).port || 80) !== input.port)
			throw new ToolError("conflict");
		if (match.view.url) match.port ??= input.port;
		return match;
	}
	if (running.length >= 4 || totalRunning >= 32 || (input.port && running.some((entry) => entry.port === input.port)))
		throw new ToolError("conflict");
}

function updateJob(entry: Entry, notice: JobNotice, ready: () => void) {
	const view = entry.view;
	switch (notice.type) {
		case "spawned":
			if (!entry.port) view.status = "running";
			break;
		case "listener": {
			const verified = notice.url && (!entry.port || Number(new URL(notice.url).port || 80) === entry.port);
			if (verified) view.url = notice.url;
			else delete view.url;
			view.status = entry.port && !verified ? "starting" : "running";
			if (verified) ready();
			break;
		}
		case "finished":
			view.exit_code = notice.code;
			break;
	}
}

function recordExit(entry: Entry) {
	const { view } = entry;
	if (entry.stopping) view.status = "stopped";
	else if (view.exit_code === 0) view.status = "exited";
	else {
		view.status = "failed";
		view.error_tail = entry.stderr.text(1024) || undefined;
	}
}

function launch(input: JobCommand): Entry {
	const view: LocalBashJob = { job_id: randomUUID(), command: input.command, cwd: input.cwd, status: "starting" };
	const owner = createJobOwner(input.root);
	let worker: ReturnType<typeof fork>;
	try {
		worker = fork(workerFile, [], {
			env: { TMPDIR: tmpdir() },
			execArgv: [],
			stdio: ["ignore", "pipe", "pipe", "ipc", owner.fd],
		});
	} catch (error) {
		void owner.release(false).catch(() => {});
		throw error;
	}
	totalRunning++;
	let ready!: () => void;
	let exited = false;
	let confirmedFinished = false;
	const entry: Entry = {
		view,
		port: input.port,
		stdout: tail(),
		stderr: tail(),
		stopping: false,
		ready: new Promise<void>((resolve) => {
			ready = resolve;
		}),
		stop() {
			if (exited || entry.stopping) return;
			entry.stopping = true;
			delete view.url;
			worker.kill("SIGTERM");
		},
		done: new Promise<void>((resolve, reject) => {
			async function finish() {
				if (exited) return;
				exited = true;
				try {
					await owner.release(!confirmedFinished);
					recordExit(entry);
					resolve();
				} catch {
					view.status = "failed";
					view.error_tail = "无法核实本机任务的进程组清理结果";
					reject(new ToolError("io_error"));
				} finally {
					totalRunning--;
					delete view.url;
					view.exit_code ??= null;
					ready();
				}
			}
			worker.once("exit", finish);
			worker.once("error", () => {
				if (!worker.pid) void finish();
			});
		}),
	};
	worker.stdout?.on("data", (bytes: Buffer) => entry.stdout.append(bytes));
	worker.stderr?.on("data", (bytes: Buffer) => entry.stderr.append(bytes));
	worker.on("error", () => entry.stop());
	worker.on("message", (notice: JobNotice) => {
		if (notice.type === "finished") confirmedFinished = true;
		if (!exited && !entry.stopping) updateJob(entry, notice, ready);
	});
	worker.send({ ...input, ownerDirectory: owner.directory }, (error) => {
		if (error) entry.stop();
	});
	return entry;
}

/** The host can read or stop jobs directly. Starting a command goes through the Bash tool approval. */
export function createBashJobs(): BashJobs {
	const entries = new Map<string, Entry>();
	let unavailable: "permission_denied" | "io_error" | undefined;
	function entryFor(id: string) {
		const entry = entries.get(id);
		if (!entry) throw new ToolError("not_found");
		return entry;
	}
	const jobs: BashJobs = {
		list: () => [...entries.values()].map(({ view }) => ({ ...view })),
		logs(id) {
			const { view, stdout, stderr } = entryFor(id);
			return {
				job: { ...view },
				stdout: stdout.text(),
				stderr: stderr.text(),
				truncated: stdout.truncated() || stderr.truncated(),
			};
		},
		async stop(id) {
			const entry = entryFor(id);
			entry.stop();
			await entry.done;
			return { ...entry.view };
		},
		async close() {
			unavailable ??= "permission_denied";
			const pending = [...entries.values()];
			for (const entry of pending) entry.stop();
			await Promise.all(pending.map((entry) => entry.done));
			entries.clear();
		},
	};
	manager.set(jobs, async (input, signal) => {
		signal.throwIfAborted();
		if (unavailable) throw new ToolError(unavailable);
		assertJobWorkspace(jobs, input.root);
		if (!workspaceBashAvailable()) throw new ToolError("sandbox_unavailable");
		workspace.set(jobs, input.root);
		const duplicate = checkDuplicate([...entries.values()].filter(active), input);
		if (duplicate) return { ...duplicate.view };
		if (entries.size >= 20) {
			const oldest = [...entries.values()].find((entry) => !active(entry));
			if (oldest) entries.delete(oldest.view.job_id);
		}
		const entry = launch(input);
		entries.set(entry.view.job_id, entry);
		void entry.done.catch(() => {
			unavailable = "io_error";
		});
		let timer: NodeJS.Timeout | undefined;
		signal.addEventListener("abort", entry.stop, { once: true });
		try {
			await Promise.race([
				entry.ready,
				new Promise<void>((resolve) => {
					timer = setTimeout(resolve, 6000);
				}),
			]);
			if (signal.aborted) {
				await entry.done;
				throw new ToolError("cancelled");
			}
			return { ...entry.view };
		} finally {
			clearTimeout(timer);
			signal.removeEventListener("abort", entry.stop);
		}
	});
	return jobs;
}

export function startBashJob(jobs: BashJobs, input: JobCommand, signal: AbortSignal) {
	const start = manager.get(jobs);
	if (!start) throw new ToolError("permission_denied");
	return start(input, signal);
}
