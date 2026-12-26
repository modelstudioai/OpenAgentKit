#!/usr/bin/env node
import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { createDeviceWorker, type DeviceWorkerOptions, WorkerError } from "@openagentkit/device-sdk/worker";
import { allowedReadPath, codexFileDriver, codexReadDriver, ensure, matchesFile } from "./codex.js";

export interface ExampleWorkerOptions extends Omit<DeviceWorkerOptions, "drivers" | "acceptTarget"> {
	file?: string;
	allowReadTasks?: boolean;
	codex?: string;
}

function allowedFileSize(size: number, exactFile?: string) {
	return exactFile ? size > 0 && size <= 1024 : size <= 16384;
}

/** 仅供显式接入的示例宿主使用。允许独立安装的 Worker SDK 复用相同的只读验收驱动。 */
export function exampleWorkerOptions(options: ExampleWorkerOptions): DeviceWorkerOptions {
	const { file, allowReadTasks, codex, ...connection } = options;
	ensure(Boolean(file) !== Boolean(allowReadTasks), "choose_one_mode");
	const workspace = realpathSync(connection.workspace);
	mkdirSync(connection.state, { recursive: true, mode: 0o700 });
	const state = realpathSync(connection.state);
	const driver = allowReadTasks
		? codexReadDriver(workspace, state, codex)
		: codexFileDriver(workspace, state, file, codex);
	return {
		...connection,
		drivers: { codex: driver },
		acceptTarget(job) {
			if (file && !matchesFile(job, file)) return false;
			const relative = (job.path ?? file ?? ".").replace(/^\.\//, "");
			if (relative === ".") return !file;
			if (!allowedReadPath(relative)) return false;
			const info = lstatSync(join(workspace, relative), { throwIfNoEntry: false });
			if (!info) return false;
			if (info.isDirectory()) return !file;
			return info.isFile() && info.nlink === 1 && allowedFileSize(info.size, file);
		},
	};
}

export async function createExampleDeviceWorker(options: ExampleWorkerOptions): ReturnType<typeof createDeviceWorker> {
	return createDeviceWorker(exampleWorkerOptions(options));
}

async function pairingCode() {
	const stdin = createInterface({ input: process.stdin, terminal: false });
	try {
		for await (const line of stdin) return line.trim();
		throw new WorkerError("missing_code");
	} finally {
		stdin.close();
	}
}

async function main() {
	const { values } = parseArgs({
		options: {
			url: { type: "string" },
			state: { type: "string" },
			workspace: { type: "string" },
			file: { type: "string" },
			codex: { type: "string" },
			pair: { type: "boolean" },
			"allow-read-tasks": { type: "boolean" },
			"heartbeat-ms": { type: "string" },
			"wait-ms": { type: "string" },
			help: { type: "boolean", short: "h" },
		},
	});
	if (values.help) {
		process.stdout.write(
			"kit-device-worker --url <HTTPS 服务来源> --state <私有目录> --workspace <独立工作区> (--file <校验文件名> | --allow-read-tasks) [--pair] [--codex <路径>]\n",
		);
		process.stdout.write(
			"首次启动用 --pair，从标准输入接收一行一次性配对码。后续启动省略 --pair。--file 只校验固定文件。--allow-read-tasks 会将一份只读文本或一层目录清单交给 Codex 分析。\n",
		);
		return;
	}
	ensure(
		values.url && values.state && values.workspace && (values.file || values["allow-read-tasks"]),
		"missing_arguments",
	);
	const stop = new AbortController();
	const shutdown = () => stop.abort();
	process.once("SIGINT", shutdown);
	process.once("SIGTERM", shutdown);
	const worker = await createExampleDeviceWorker({
		url: values.url,
		state: values.state,
		workspace: values.workspace,
		file: values.file,
		codex: values.codex,
		allowReadTasks: values["allow-read-tasks"],
		code: values.pair ? await pairingCode() : undefined,
		heartbeatMs: values["heartbeat-ms"] ? Number(values["heartbeat-ms"]) : undefined,
		waitMs: values["wait-ms"] ? Number(values["wait-ms"]) : undefined,
		onPhase(phase, info) {
			process.stdout.write(`${JSON.stringify({ phase, ...info })}\n`);
		},
	});
	try {
		process.stdout.write(`${JSON.stringify({ phase: "ready", deviceId: worker.deviceId, ready: worker.ready })}\n`);
		await worker.run(stop.signal);
	} finally {
		worker.close();
	}
}

if (import.meta.main)
	await main().catch((error) => {
		console.error(
			JSON.stringify({
				phase: "stopped",
				reason: error instanceof WorkerError ? error.kind : "worker_error",
				status: error instanceof WorkerError ? error.status : undefined,
			}),
		);
		process.exitCode = 1;
	});
