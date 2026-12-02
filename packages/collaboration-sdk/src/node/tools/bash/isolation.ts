import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmdirSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, parse, sep } from "node:path";
import { ToolError } from "../../../file-tools/errors.js";

const launcher = "/usr/bin/sandbox-exec";
const profile = `(version 1)
(deny default)
(import "dyld-support.sb")
(allow process-fork)
(allow signal (target same-sandbox))
(allow sysctl-read (sysctl-name-prefix "hw.")
  (sysctl-name "kern.argmax" "kern.hostname" "kern.version" "kern.osrelease" "kern.ostype" "kern.osversion" "kern.osproductversion"))
(allow network-bind network-inbound (local tcp "localhost:*"))
(allow file-read* (literal "/dev/null" "/dev/random" "/dev/urandom" "/System/Library/OpenSSL/openssl.cnf"))
(allow file-write-data (literal "/dev/null"))
(allow file-read* file-map-executable process-exec
  (subpath "/bin") (subpath "/usr/bin") (subpath "/usr/lib")
  (subpath "/System/Library/Frameworks") (subpath "/System/Library/PrivateFrameworks")
  (literal (param "NODE")) (subpath (param "PROJECT")) (subpath (param "TEMP")))
(allow file-write* (subpath (param "PROJECT")) (subpath (param "TEMP")))`;

function seatbelt(root: string, temporary: string) {
	const node = realpathSync(process.execPath);
	const bin = dirname(node);
	const modules = join(dirname(bin), "lib", "node_modules");
	const params = ["-D", `PROJECT=${root}`, "-D", `TEMP=${temporary}`, "-D", `NODE=${node}`];
	const rules = [profile];
	const parents = new Set<string>();
	function allowParents(path: string) {
		for (let dir = dirname(path); !parents.has(dir); dir = dirname(dir)) parents.add(dir);
	}
	for (const path of [root, temporary, node]) allowParents(path);
	for (const name of ["npm", "pnpm", "corepack"]) {
		const entry = join(bin, name);
		const packageRoot = join(modules, name);
		try {
			if (realpathSync(packageRoot) !== packageRoot || !realpathSync(entry).startsWith(packageRoot + sep)) continue;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		allowParents(packageRoot);
		params.push("-D", `CLI_${name}=${entry}`, "-D", `PKG_${name}=${packageRoot}`);
		rules.push(`(allow file-read* process-exec (literal (param "CLI_${name}")) (subpath (param "PKG_${name}")))`);
	}
	for (const [index, path] of [...parents].entries()) {
		params.push("-D", `P${index}=${path}`);
		rules.push(`(allow file-read-metadata (literal (param "P${index}")))`);
	}
	return {
		executable: launcher,
		args: [...params, "-p", rules.join("\n"), "--", "/bin/bash", "--noprofile", "--norc", "-c"],
		env: { PATH: `${bin}:/usr/bin:/bin`, HOME: temporary, TMPDIR: temporary, LANG: "C", LC_ALL: "C" },
	};
}

let available: boolean | undefined;
/** Probe the installed sandbox once per process without executing any project code. */
export function workspaceBashAvailable(): boolean {
	if (available !== undefined) return available;
	available = false;
	if (process.platform !== "darwin") return false;
	let directory: string | undefined;
	try {
		directory = mkdtempSync(join(tmpdir(), "kit-bash-probe-"));
		const root = realpathSync(directory);
		const spec = seatbelt(root, root);
		const probe = spawnSync(spec.executable, [...spec.args, ":"], {
			cwd: root,
			env: spec.env,
			stdio: "ignore",
			timeout: 2000,
		});
		available = probe.status === 0;
	} catch {
		available = false;
	} finally {
		if (directory) {
			try {
				rmdirSync(directory);
			} catch {
				available = false;
			}
		}
	}
	return available;
}

export async function withWorkspaceBash<T>(
	root: string,
	run: (spec: ReturnType<typeof seatbelt>) => Promise<T>,
	temporaryParent = tmpdir(),
): Promise<T> {
	if (!workspaceBashAvailable() || root === parse(root).root) throw new ToolError("sandbox_unavailable");
	const directory = await mkdtemp(join(temporaryParent, "kit-bash-private-"));
	try {
		const temporary = await realpath(directory);
		return await run(seatbelt(root, temporary));
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}
