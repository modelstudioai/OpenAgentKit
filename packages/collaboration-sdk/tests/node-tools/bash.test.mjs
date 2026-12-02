import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createLocalFileTools } from "@openagentkit/collaboration-sdk/node";

const windows = process.platform === "win32";
const shell = windows ? "pwsh" : "bash";
const writeMarker = windows ? "[IO.File]::WriteAllText('marker', 'approved')" : "printf approved > marker";

async function workspace(t) {
	const dir = await realpath(await mkdtemp(join(tmpdir(), "kit-bash-")));
	t.after(() => rm(dir, { force: true, recursive: true }));
	const root = join(dir, "workspace");
	await mkdir(join(root, "nested"), { recursive: true });
	return { dir, root };
}

function bash(sdk, args, signal) {
	return sdk.execute({ name: "bash", arguments: args, signal });
}

function error(result, code) {
	assert.equal(result.ok, false);
	assert.equal(result.error.code, code);
}

test("已有目录授权不会启用 bash，模型参数不能代替宿主确认", async (t) => {
	const { root } = await workspace(t);
	for (const writableRoots of [[], [root]]) {
		const sdk = createLocalFileTools({ root, writableRoots });
		assert.ok(!sdk.definitions.some((definition) => definition.name === "bash"));
		error(await bash(sdk, { command: writeMarker }), "permission_denied");
	}

	let requests = 0;
	const sdk = createLocalFileTools({ root, bash: { confirm: () => ++requests === 2 } });
	const definition = sdk.definitions.find((item) => item.name === "bash");
	assert.deepEqual(definition.parameters.required, ["command"]);
	error(await bash(sdk, { command: writeMarker, confirmed: true }), "invalid_arguments");
	assert.equal(requests, 0);
	error(await bash(sdk, { command: writeMarker }), "permission_denied");
	await assert.rejects(access(join(root, "marker")), { code: "ENOENT" });
	assert.equal((await bash(sdk, { command: writeMarker })).ok, true);
	assert.equal(await readFile(join(root, "marker"), "utf8"), "approved");
	error(await bash(sdk, { command: writeMarker }), "permission_denied");
	assert.equal(requests, 3);
});

test("确认展示真实命令、起始目录及 shell，执行以宿主权限返回两路输出与退出码", async (t) => {
	const { root, dir } = await workspace(t);
	await writeFile(join(dir, "sibling.txt"), "from sibling");
	const approvals = [];
	const sdk = createLocalFileTools({
		root,
		bash: {
			confirm: (request) => {
				approvals.push(request);
				return true;
			},
		},
	});
	const command = windows
		? "[Console]::Out.Write([IO.File]::ReadAllText('../../sibling.txt')); [Console]::Error.Write('detail'); exit 17"
		: "cat ../../sibling.txt; printf detail >&2; exit 17";
	for (const cwd of ["nested", join(root, "nested")]) {
		const result = await bash(sdk, { command, cwd, timeout_ms: 10_000 });
		assert.ok(result.ok, JSON.stringify(result));
		assert.deepEqual(result.data, {
			stdout: "from sibling",
			stderr: "detail",
			exit_code: 17,
			signal: null,
			truncated: false,
		});
		const request = approvals.at(-1);
		assert.equal(request.command, command);
		assert.equal(request.cwd, join(root, "nested"));
		assert.equal(request.shell, shell);
		assert.equal(request.timeout_ms, 10_000);
	}
	error(await bash(sdk, { command, cwd: dir }), "out_of_scope");
	assert.equal(approvals.length, 2);
});

test("持续排空过量输出，stdout 和 stderr 共用 64 KiB 预算", async (t) => {
	const { root } = await workspace(t);
	const sdk = createLocalFileTools({ root, bash: { confirm: () => true } });
	const command = windows
		? "[Console]::Out.Write('a' * 60000); [Console]::Error.Write('b' * 60000)"
		: "printf '%060000d' 0; printf '%060000d' 0 >&2";
	const result = await bash(sdk, { command });
	assert.ok(result.ok, JSON.stringify(result));
	assert.equal(result.data.exit_code, 0);
	assert.equal(result.data.truncated, true);
	assert.equal(Buffer.byteLength(result.data.stdout) + Buffer.byteLength(result.data.stderr), 64 * 1024);
});

test("等待用户确认时可取消，迟到的同意不会启动命令", { timeout: 4000 }, async (t) => {
	const { root } = await workspace(t);
	const asked = Promise.withResolvers();
	const answer = Promise.withResolvers();
	const abort = new AbortController();
	const sdk = createLocalFileTools({
		root,
		bash: {
			confirm: (_request, signal) => {
				asked.resolve(signal);
				return answer.promise;
			},
		},
	});
	const result = bash(sdk, { command: writeMarker }, abort.signal);
	const confirmationSignal = await asked.promise;
	abort.abort();
	error(await result, "cancelled");
	assert.ok(confirmationSignal.aborted);
	answer.resolve(true);
	await assert.rejects(access(join(root, "marker")), { code: "ENOENT" });
});

test("已启动的前台命令可超时或由调用方取消", { timeout: 10_000 }, async (t) => {
	const { root } = await workspace(t);
	const sdk = createLocalFileTools({ root, bash: { confirm: () => true } });
	const pause = windows ? "Start-Sleep -Seconds 20" : "sleep 20";
	error(await bash(sdk, { command: pause, timeout_ms: 150 }), "timeout");
	const abort = new AbortController();
	t.after(() => abort.abort());
	const result = bash(sdk, { command: `${writeMarker}; ${pause}` }, abort.signal);
	// 子进程写出标记后才取消，避免只覆盖 spawn 之前的路径。
	for (let i = 0; i < 100; i++) {
		if (
			await access(join(root, "marker")).then(
				() => true,
				() => false,
			)
		)
			break;
		await delay(30);
	}
	await access(join(root, "marker"));
	abort.abort();
	error(await result, "cancelled");
});

test("POSIX shell 结束时一并清理普通后台子进程", { skip: windows }, async (t) => {
	const { root } = await workspace(t);
	const sdk = createLocalFileTools({ root, bash: { confirm: () => true } });
	const result = await bash(sdk, { command: "(sleep 0.6; printf left > lingering) & printf foreground" });
	assert.ok(result.ok, JSON.stringify(result));
	assert.equal(result.data.stdout, "foreground");
	await delay(850);
	await assert.rejects(access(join(root, "lingering")), { code: "ENOENT" });
});

test("确认期间起始目录被替换时拒绝执行", async (t) => {
	const { root } = await workspace(t);
	const sdk = createLocalFileTools({
		root,
		bash: {
			async confirm({ cwd }) {
				await rename(cwd, join(root, "previous"));
				await mkdir(cwd);
				return true;
			},
		},
	});
	error(await bash(sdk, { cwd: "nested", command: writeMarker }), "conflict");
	await assert.rejects(access(join(root, "nested", "marker")), { code: "ENOENT" });
});

test("子进程仅继承基础环境变量", async (t) => {
	const { root } = await workspace(t);
	const key = "KIT_BASH_TEST_PRIVATE";
	const previous = process.env[key];
	process.env[key] = "test-only-value";
	t.after(() => {
		if (previous === undefined) delete process.env[key];
		else process.env[key] = previous;
	});
	const sdk = createLocalFileTools({ root, bash: { confirm: () => true } });
	const command = windows ? "if ($env:KIT_BASH_TEST_PRIVATE) { exit 17 }" : 'test -z "$KIT_BASH_TEST_PRIVATE"';
	const result = await bash(sdk, { command });
	assert.ok(result.ok, JSON.stringify(result));
	assert.equal(result.data.exit_code, 0);
});
