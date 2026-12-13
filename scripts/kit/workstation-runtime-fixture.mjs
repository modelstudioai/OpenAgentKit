import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

export const target = `${process.platform}-${process.arch}`;

export async function unpackWorkstation(archive = `.scratch/web-runtime/openagentkit-web-${target}.tgz`) {
	const root = await mkdtemp(join(tmpdir(), "kit-workstation-"));
	try {
		const runtime = join(root, "runtime");
		const cwd = join(root, "client");
		const state = join(root, "state");
		await Promise.all([mkdir(runtime), mkdir(cwd)]);
		execFileSync("tar", ["-xzf", resolve(archive), "-C", runtime]);
		return {
			runtime,
			state,
			start: (launch = { mock: true }, port = 0) => startWorkstation({ runtime, state, cwd, launch, port }),
			dispose: () => rm(root, { recursive: true, force: true }),
		};
	} catch (error) {
		await rm(root, { recursive: true, force: true });
		throw error;
	}
}

async function startWorkstation({ runtime, state, cwd, launch, port }) {
	const node = join(runtime, "bin", process.platform === "win32" ? "node.exe" : "node");
	const child = spawn(node, [join(runtime, "apps", "server", "dist", "local-web.js"), state, String(port)], {
		cwd,
		env: { ...process.env, PATH: "", NODE_PATH: undefined, NODE_OPTIONS: undefined },
		stdio: ["pipe", "pipe", "inherit"],
	});
	child.stdin.on("error", () => undefined);
	child.stdin.write(`${JSON.stringify(launch)}\n`);
	const exited = new Promise((resolveExit, rejectExit) => {
		child.once("error", rejectExit);
		child.once("close", resolveExit);
	});
	const lines = createInterface({ input: child.stdout });
	const ready = new Promise((resolveReady) => {
		lines.on("line", (line) => {
			if (line.startsWith("KIT_WEB_READY ")) resolveReady(JSON.parse(line.slice("KIT_WEB_READY ".length)));
		});
	});
	const timer = setTimeout(() => child.kill(), 30_000);
	try {
		const page = await Promise.race([
			ready,
			exited.then((code) => {
				throw new Error(`Kit 在就绪前退出（${code}）`);
			}),
		]);
		return {
			...page,
			async stop() {
				child.stdin.end();
				const timeout = setTimeout(() => child.kill(), 8_000);
				try {
					return await exited;
				} finally {
					clearTimeout(timeout);
					lines.close();
				}
			},
		};
	} catch (error) {
		child.kill();
		await exited.catch(() => undefined);
		lines.close();
		throw error;
	} finally {
		clearTimeout(timer);
	}
}
