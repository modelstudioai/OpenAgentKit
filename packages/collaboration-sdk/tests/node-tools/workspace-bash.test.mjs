import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { test } from "node:test";
import { createLocalFileTools, workspaceBashAvailable } from "@openagentkit/collaboration-sdk/node";

test("选定项目的命令在受限 Shell 中运行，平台不支持时拒绝执行", async (t) => {
	const fixture = await realpath(await mkdtemp(join(tmpdir(), "kit-bash-isolation-")));
	t.after(() => rm(fixture, { recursive: true, force: true }));
	const root = join(fixture, "project");
	await mkdir(join(root, "src"), { recursive: true });
	await writeFile(join(fixture, "neighbor"), "fixture only");
	await writeFile(join(root, "src", "input"), "from project");
	let approval;
	const tools = createLocalFileTools({
		root,
		bash: {
			isolation: "workspace",
			confirm: (request) => {
				approval = request;
				return true;
			},
		},
	});
	const run = (command) => tools.execute({ name: "bash", arguments: { cwd: "src", command } });
	if (!workspaceBashAvailable()) {
		const result = await run("echo unconfined > marker");
		assert.equal(result.error.code, "sandbox_unavailable");
		await assert.rejects(access(join(root, "src", "marker")), { code: "ENOENT" });
		return;
	}
	const listener = createServer((socket) => socket.end());
	await new Promise((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
	t.after(() => new Promise((resolve) => listener.close(resolve)));
	await writeFile(
		join(root, "src", "check.cjs"),
		`
		const assert = require("node:assert/strict");
		const fs = require("node:fs");
		const net = require("node:net");
		const path = require("node:path");
		assert.equal(fs.readFileSync("input", "utf8"), "from project");
		fs.writeFileSync("marker", "from sandbox");
		fs.writeFileSync(path.join(process.env.TMPDIR, "scratch"), "private");
		assert.throws(() => fs.readFileSync("../../neighbor"), { code: "EPERM" });
		assert.throws(() => fs.writeFileSync("../../neighbor", "changed"), { code: "EPERM" });
		const listener = net.createServer();
		listener.listen(0, "127.0.0.1", () => listener.close());
		const client = net.connect(Number(process.argv[2]), "127.0.0.1");
		client.on("connect", () => { client.destroy(); throw new Error("unexpected fixture connection"); });
		client.on("error", error => assert.equal(error.code, "EPERM"));
		console.log(process.env.TMPDIR);
	`,
	);
	const result = await run(`node check.cjs ${listener.address().port}`);
	assert.ok(result.ok, JSON.stringify(result));
	assert.equal(result.data.exit_code, 0, JSON.stringify(result.data));
	assert.equal(approval.workspace_root, root);
	assert.equal(approval.cwd, join(root, "src"));
	assert.equal(await readFile(join(root, "src", "marker"), "utf8"), "from sandbox");
	assert.equal(await readFile(join(fixture, "neighbor"), "utf8"), "fixture only");
	await assert.rejects(access(result.data.stdout.trim()), { code: "ENOENT" });

	await writeFile(
		join(root, "src", "package.json"),
		JSON.stringify({
			name: "kit-workspace-fixture",
			version: "1.0.0",
			scripts: { check: "node -p '6 * 7'" },
		}),
	);
	const bin = dirname(await realpath(process.execPath));
	for (const name of ["npm", "pnpm"]) {
		const entry = await realpath(join(bin, name)).catch(() => undefined);
		if (!entry?.startsWith(join(dirname(bin), "lib", "node_modules", name) + sep)) continue;
		const command = await run(`${name} run check`);
		assert.ok(command.ok, JSON.stringify(command));
		assert.equal(command.data.exit_code, 0, JSON.stringify(command.data));
		assert.match(command.data.stdout, /^42$/m);
	}
});
