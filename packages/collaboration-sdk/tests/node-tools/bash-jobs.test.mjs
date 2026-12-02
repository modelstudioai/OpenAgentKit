import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import fs, { access, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createBashJobs, createLocalFileTools, workspaceBashAvailable } from "@openagentkit/collaboration-sdk/node";

async function service(t, expectCleanupError = false) {
	const root = await realpath(await mkdtemp(join(tmpdir(), "kit-background-test-")));
	const jobs = createBashJobs();
	const approvals = [];
	let allow = true;
	const options = {
		root,
		bash: {
			jobs,
			isolation: "workspace",
			confirm(request) {
				approvals.push(request);
				return allow;
			},
		},
	};
	const tool = createLocalFileTools(options);
	t.after(async () => {
		if (expectCleanupError) await assert.rejects(jobs.close(), { code: "io_error" });
		else await jobs.close();
		await rm(root, { recursive: true, force: true });
	});
	return {
		root,
		jobs,
		approvals,
		decide(value) {
			allow = value;
		},
		run: (args) => tool.execute({ name: "bash", arguments: args }),
	};
}

async function listen() {
	const server = createServer((socket) => socket.end());
	await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
	return { port: server.address().port, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function waitFor(value, timeout = 6000) {
	const end = Date.now() + timeout;
	do {
		const result = value();
		if (result) return result;
		await delay(50);
	} while (Date.now() < end);
	assert.fail("等待任务状态超时");
}

test("只有隔离任务表可启动后台任务，动作参数和逐次确认相互绑定", async (t) => {
	const s = await service(t);
	assert.throws(() => createLocalFileTools({ root: s.root, bash: { jobs: s.jobs, confirm: () => true } }));
	s.decide(false);
	const request = { action: "start", command: "printf background", port: 4321 };
	assert.equal((await s.run(request)).error.code, "permission_denied");
	assert.deepEqual(
		{
			action: s.approvals[0].action,
			command: s.approvals[0].command,
			port: s.approvals[0].port,
			cwd: s.approvals[0].cwd,
			root: s.approvals[0].workspace_root,
		},
		{ action: "start", command: request.command, port: request.port, cwd: s.root, root: s.root },
	);
	assert.deepEqual((await s.run({ action: "list" })).data, { jobs: [] });
	assert.equal((await s.run({ ...request, timeout_ms: 100 })).error.code, "invalid_arguments");
	assert.equal((await s.run({ action: "list", command: ":" })).error.code, "invalid_arguments");
	assert.equal(s.approvals.length, 1);
});

test("监听来自任务进程组，日志保留末尾，重复启动和停止各有确定结果", { skip: !workspaceBashAvailable() }, async (t) => {
	const s = await service(t);
	const other = await listen();
	t.after(other.close);
	const fake = `http://127.0.0.1:${other.port}`;
	const command = `printf '%040000d\\n' 1; echo '${fake}'; echo "$TMPDIR" >&2; sleep 20`;
	const args = { run_in_background: true, command, port: other.port };
	const started = await s.run(args);
	assert.ok(started.ok, JSON.stringify(started));
	assert.equal(started.data.status, "starting");
	assert.equal(started.data.url, undefined);
	const id = started.data.job_id;
	assert.equal((await s.run(args)).data.job_id, id);
	assert.equal((await s.run({ ...args, command: "sleep 30" })).error.code, "conflict");
	const log = (await s.run({ action: "logs", job_id: id })).data;
	assert.ok(log.truncated);
	assert.ok(log.stdout.trimEnd().endsWith(fake));
	assert.ok(Buffer.byteLength(log.stdout) <= 32768);
	assert.deepEqual((await s.run({ action: "list" })).data.jobs, [started.data]);
	const temp = log.stderr.trim();
	await access(temp);
	s.decide(false);
	assert.equal((await s.run({ action: "stop", job_id: id })).error.code, "permission_denied");
	assert.equal(s.approvals.at(-1).action, "stop");
	assert.equal(s.approvals.at(-1).job_id, id);
	assert.equal(s.approvals.at(-1).command, command);
	s.decide(true);
	assert.equal((await s.run({ action: "stop", job_id: id })).data.status, "stopped");
	assert.equal((await s.jobs.stop(id)).status, "stopped");
	await assert.rejects(access(temp), { code: "ENOENT" });
	assert.throws(() => createBashJobs().logs(id), { code: "not_found" });
});

test("pnpm dev 未提供端口时发现真实服务地址和退出状态", { skip: !workspaceBashAvailable() }, async (t) => {
	const bin = dirname(await realpath(process.execPath));
	const pnpm = await realpath(join(bin, "pnpm")).catch(() => "");
	if (!pnpm.startsWith(join(dirname(bin), "lib", "node_modules", "pnpm") + sep))
		return t.skip("当前 Node 安装未包含 pnpm");
	const s = await service(t);
	await writeFile(
		join(s.root, "package.json"),
		JSON.stringify({ name: "kit-serve-fixture", version: "1.0.0", scripts: { dev: "node server.cjs" } }),
	);
	await writeFile(
		join(s.root, "server.cjs"),
		'require("node:http").createServer((_req,res)=>res.end("kit-pnpm")).listen(0,"127.0.0.1")',
	);
	const start = await s.run({ run_in_background: true, command: "pnpm dev" });
	assert.ok(start.ok, JSON.stringify(start));
	assert.match(start.data.url, /^http:\/\/127\.0\.0\.1:\d+$/);
	const port = Number(new URL(start.data.url).port);
	assert.equal((await s.run({ action: "start", command: "pnpm dev", port })).data.job_id, start.data.job_id);
	assert.equal(
		(await s.run({ action: "start", command: "pnpm dev", port: port + (port === 65535 ? -1 : 1) })).error.code,
		"conflict",
	);
	assert.equal(await (await fetch(start.data.url)).text(), "kit-pnpm");
	const address = start.data.url;
	await s.jobs.stop(start.data.job_id);
	await assert.rejects(fetch(address));
	const failed = await s.run({ action: "start", command: "echo kit-failure >&2; exit 17" });
	assert.equal(failed.data.exit_code, 17);
	assert.equal(failed.data.status, "failed");
	assert.equal(failed.data.error_tail.trim(), "kit-failure");
	const binary = await s.run({
		action: "start",
		command: `node -e "process.stderr.write(Buffer.alloc(30000,255));process.exitCode=2"`,
	});
	const binaryLogs = s.jobs.logs(binary.data.job_id);
	assert.ok(Buffer.byteLength(binary.data.error_tail) <= 1024);
	assert.ok(Buffer.byteLength(binaryLogs.stderr) <= 32768);
	assert.ok(binaryLogs.truncated);
});

test("开发服务可运行超过前台 120 秒上限，停止后端口关闭", {
	skip: !workspaceBashAvailable() || process.env.KIT_LONG_BASH_TEST !== "1",
	timeout: 142000,
}, async (t) => {
	const s = await service(t);
	const reserved = await listen();
	await reserved.close();
	const url = `http://127.0.0.1:${reserved.port}`;
	await writeFile(
		join(s.root, "server.cjs"),
		`require("node:http").createServer((_req,res)=>res.end("kit-job")).listen(${reserved.port}, "127.0.0.1")`,
	);
	const result = await s.run({ action: "start", command: "node server.cjs", port: reserved.port });
	assert.ok(result.ok, JSON.stringify(result));
	const job = await waitFor(() => s.jobs.list().find((item) => item.url === url));
	assert.equal(job.status, "running");
	assert.equal(await (await fetch(url)).text(), "kit-job");
	await delay(120100);
	assert.equal(s.jobs.list()[0].url, url);
	assert.equal(await (await fetch(url)).text(), "kit-job");
	await s.jobs.stop(job.job_id);
	await assert.rejects(fetch(url));
});

test("回收结果未知时保留诊断信息，并阻止同一授权继续启动任务", { skip: !workspaceBashAvailable() }, async (t) => {
	const s = await service(t, true);
	const command = `echo "$TMPDIR" >&2; exec node -e 'require("node:net").createServer().listen(0,"127.0.0.1")'`;
	const { data: job } = await s.run({ action: "start", command });
	assert.ok(job.url);
	const ownerDirectory = dirname(s.jobs.logs(job.job_id).stderr.trim());
	const remove = fs.rm;
	const mocked = t.mock.method(fs, "rm", async (path, options) => {
		await remove(path, options);
		if (path === ownerDirectory) throw new Error("fixture cleanup outcome unknown");
	});
	syncBuiltinESMExports();
	try {
		await assert.rejects(s.jobs.stop(job.job_id), { code: "io_error" });
		assert.equal(s.jobs.logs(job.job_id).job.status, "failed");
		assert.equal(s.jobs.list()[0].url, undefined);
		assert.equal((await s.run({ action: "start", command: "printf unstarted" })).error.code, "io_error");
	} finally {
		mocked.mock.restore();
		syncBuiltinESMExports();
	}
});

test("可信监督进程异常结束时，宿主核实本任务所有者后关闭端口并回收临时目录", {
	skip: !workspaceBashAvailable(),
}, async (t) => {
	const s = await service(t);
	await writeFile(
		join(s.root, "server.cjs"),
		`
		require("node:fs").writeFileSync("fixture.json", JSON.stringify({ parent: process.ppid, temp: process.env.TMPDIR }));
		require("node:http").createServer((_req,res)=>res.end("kit-fixture")).listen(0,"127.0.0.1");
	`,
	);
	const job = (await s.run({ action: "start", command: "exec node server.cjs" })).data;
	assert.ok(job.url);
	const info = JSON.parse(await readFile(join(s.root, "fixture.json"), "utf8"));
	async function parentOf(pid) {
		const result = await promisify(execFile)("/bin/ps", ["-p", String(pid), "-o", "ppid="]);
		return Number(result.stdout.trim());
	}
	const supervisor = await parentOf(info.parent);
	assert.equal(await parentOf(supervisor), process.pid);
	process.kill(supervisor, "SIGKILL");
	await waitFor(() => s.jobs.list()[0]?.status === "failed");
	assert.notEqual(s.jobs.list()[0].error_tail, "无法核实本机任务的进程组清理结果");
	await assert.rejects(fetch(job.url));
	await assert.rejects(access(info.temp), { code: "ENOENT" });
});

test("Kit 进程异常退出时，监督进程通过 IPC 失联关闭自己的服务", { skip: !workspaceBashAvailable() }, async (t) => {
	const s = await service(t);
	const sdk = import.meta.resolve("@openagentkit/collaboration-sdk/node");
	await writeFile(
		join(s.root, "owner.mjs"),
		`
		import {createLocalFileTools,createBashJobs} from ${JSON.stringify(sdk)};
		const jobs=createBashJobs();
		const tool=createLocalFileTools({root:process.cwd(),bash:{jobs,isolation:"workspace",confirm:()=>true}});
		const command="node server.cjs";
		const result=await tool.execute({name:"bash",arguments:{action:"start",command}});
		process.send(result);
	`,
	);
	await writeFile(
		join(s.root, "server.cjs"),
		'require("node:http").createServer((_req,res)=>res.end("kit-crash")).listen(0,"127.0.0.1")',
	);
	const owner = fork(join(s.root, "owner.mjs"), [], {
		cwd: s.root,
		env: { TMPDIR: tmpdir() },
		execArgv: [],
		silent: true,
	});
	t.after(() => owner.kill("SIGKILL"));
	const started = await new Promise((resolve, reject) => {
		owner.once("message", resolve);
		owner.once("error", reject);
	});
	assert.ok(started.data.url);
	assert.equal(await (await fetch(started.data.url)).text(), "kit-crash");
	owner.kill("SIGKILL");
	const end = Date.now() + 5000;
	while (Date.now() < end) {
		if (
			!(await fetch(started.data.url).then(
				() => true,
				() => false,
			))
		)
			return;
		await delay(50);
	}
	assert.fail("宿主停止后自建服务仍在监听");
});
