import { execFile } from "node:child_process";
import { closeSync, mkdtempSync, openSync, realpathSync, rmdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { promisify } from "node:util";
import { ToolError } from "../../../file-tools/errors.js";

/** A private descriptor held by the fixed Bash group leader, never by project code. */
export function createJobOwner(project: string) {
	const parent = realpathSync(tmpdir());
	if (parent === project || parent.startsWith(project + sep)) throw new ToolError("sandbox_unavailable");
	const directory = mkdtempSync(join(parent, "kit-job-owner-"));
	const witness = join(directory, "owner");
	let fd: number;
	try {
		fd = openSync(witness, "wx", 0o400);
	} catch (error) {
		rmdirSync(directory);
		throw error;
	}
	let closed = false;
	return {
		directory,
		fd,
		async release(verifyGroup: boolean) {
			if (closed) return;
			closed = true;
			try {
				if (verifyGroup) await reapOwner(witness);
			} finally {
				closeSync(fd);
				await rm(directory, { recursive: true, force: true });
			}
		},
	};
}

// The query selects only descriptor 3 on this unique, still-open file. A saved PID
// alone cannot identify the process after a supervisor crash.
async function reapOwner(witness: string) {
	const { stdout } = await promisify(execFile)("/usr/sbin/lsof", ["-anP", "-d", "3", "-Fpg", witness], {
		env: { LC_ALL: "C", PATH: "/usr/bin:/bin" },
		timeout: 2000,
		maxBuffer: 16384,
	}).catch((error: NodeJS.ErrnoException & { stdout?: string; stderr?: string }) => {
		if (Number(error.code) === 1 && !error.stdout && !error.stderr) return { stdout: "" };
		throw error;
	});
	let pid = 0;
	for (const field of stdout.split("\n")) {
		if (field.startsWith("p")) pid = Number(field.slice(1));
		if (pid <= 1 || pid === process.pid || field !== `g${pid}`) continue;
		try {
			process.kill(-pid, "SIGKILL");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
		}
	}
}
