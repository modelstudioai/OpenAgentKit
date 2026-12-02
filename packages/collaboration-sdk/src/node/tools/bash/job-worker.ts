import { type ChildProcess, execFile, spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import { promisify } from "node:util";
import { withWorkspaceBash } from "./isolation.js";
import { killPosixGroup } from "./process.js";

/** The host owns this IPC channel. The isolated command only inherits its output pipes. */
export interface JobCommand {
	root: string;
	cwd: string;
	command: string;
	port?: number;
}
type OwnedCommand = JobCommand & { ownerDirectory: string };

export type JobNotice =
	| { type: "spawned" }
	| { type: "listener"; url?: string }
	| { type: "finished"; code: number | null };

const inspect = promisify(execFile);

async function listener(group: number, port?: number) {
	// lsof combines process-group ownership, TCP and LISTEN in one kernel snapshot.
	const { stdout } = await inspect(
		"/usr/sbin/lsof",
		["-nP", "-a", "-g", String(group), port ? `-iTCP:${port}` : "-iTCP", "-sTCP:LISTEN", "-Fgn"],
		{ env: { LC_ALL: "C", PATH: "/usr/bin:/bin" }, timeout: 1200, maxBuffer: 65536 },
	);
	let owner = false;
	for (const field of stdout.split("\n")) {
		if (field.startsWith("p")) owner = false;
		if (field.startsWith("g")) owner = field === `g${group}`;
		if (!owner) continue;
		const match = /^n(127\.0\.0\.1|\[::1\]):([0-9]+)$/.exec(field);
		if (match && (!port || Number(match[2]) === port)) return `http://${match[1]}:${match[2]}`;
	}
}

function publish(notice: JobNotice) {
	if (process.connected) process.send?.(notice, () => {});
}

let active: ChildProcess | undefined;
let stopping = false;
function stop() {
	stopping = true;
	if (active) killPosixGroup(active);
}
process.once("disconnect", stop);
process.once("SIGTERM", stop);
process.once("SIGINT", stop);

process.once("message", async (input: OwnedCommand) => {
	let exitCode: number | null = null;
	try {
		await withWorkspaceBash(
			input.root,
			async (spec) => {
				if (stopping || !process.connected) return;
				// Keep the approved program in the group of a fixed leader holding fd 3.
				// The project receives neither that descriptor nor the supervisor's IPC.
				const wrapper = '/bin/bash --noprofile --norc -c "$1" 3<&- & child=$!; wait "$child"';
				const child = spawn(spec.executable, [...spec.args, wrapper, "kit-job", input.command], {
					cwd: input.cwd,
					env: spec.env,
					stdio: ["ignore", "inherit", "inherit", 4],
					detached: true,
				});
				active = child;
				let timer: NodeJS.Timeout | undefined;
				async function check() {
					if (!child.pid || stopping || active !== child) return;
					const url = await listener(child.pid, input.port).catch(() => undefined);
					if (stopping || active !== child) return;
					publish({ type: "listener", url });
					timer = setTimeout(check, url ? 2000 : 1000);
				}
				try {
					exitCode = await new Promise<number | null>((resolve, reject) => {
						child.once("error", reject);
						child.once("exit", resolve);
						child.once("spawn", () => {
							publish({ type: "spawned" });
							timer = setTimeout(check, 100);
						});
					});
				} finally {
					active = undefined;
					clearTimeout(timer);
					killPosixGroup(child);
				}
			},
			input.ownerDirectory,
		);
	} catch {
		exitCode = null;
	} finally {
		if (!process.connected) await rm(input.ownerDirectory, { recursive: true, force: true });
		publish({ type: "finished", code: exitCode });
		if (process.connected) process.disconnect?.();
	}
});
