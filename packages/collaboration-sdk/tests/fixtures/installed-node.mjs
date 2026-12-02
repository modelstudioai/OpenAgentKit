import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFileInvocationStore, createNodeClient } from "@openagentkit/collaboration-sdk/node";
import { Socket, until } from "./socket.mjs";

async function setup(t) {
	const fixture = await realpath(await mkdtemp(join(tmpdir(), "collab-local-tools-")));
	const root = join(fixture, "project");
	await mkdir(root);
	const sessionId = randomUUID();
	const sockets = [];
	const device = { groupId: randomUUID(), deviceId: randomUUID(), scopes: ["tools"] };
	const invocationStore = createFileInvocationStore(join(fixture, "journal"));
	const errors = [];
	const client = createNodeClient({
		baseUrl: "http://127.0.0.1",
		invocationStore,
		onError: (error) => errors.push(error.code),
		createSocket: () => {
			const socket = new Socket({ ...device, capabilities: ["connectionBoundTools", "sessionScopedLocalTools"] });
			sockets.push(socket);
			return socket;
		},
	});
	const reg = await client.registerLocalTools({ root, writableRoots: [root], sessionId, bash: true });
	await client.connect({ ...device, token: `cd_${"e".repeat(64)}` });
	t.after(async () => {
		await reg.dispose();
		client.disconnect();
		await rm(fixture, { recursive: true, force: true });
	});
	const grantId = sockets[0].frames.find((f) => f.type === "tools.replace").tools[0].localScopes[0].grantId;

	function send(name, args, options = {}) {
		const invocationId = options.invocationId ?? randomUUID();
		const socket = sockets.at(-1);
		const position = socket.frames.length;
		socket.deliver({
			type: "tool.invoke",
			name,
			sessionId,
			grantId,
			invocationId,
			callId: randomUUID(),
			turnId: randomUUID(),
			arguments: args,
			expiresAt: new Date(Date.now() + 30_000).toISOString(),
			approved: false,
			replay: false,
			...options,
		});
		return () => socket.frames.slice(position).find((f) => f.type === "tool.result" && f.invocationId === invocationId);
	}
	async function call(name, args, options = {}) {
		const result = send(name, args, options);
		await until(result, 1200);
		return result();
	}
	return { client, call, send, invocationStore, errors, fixture, root, sockets, reg, sessionId, grantId };
}

test("Node 宿主按会话绑定文件权限，包内 Worker 提供检索，已完成的修改断线后可回执重放", async (t) => {
	const { root, call, send, invocationStore, errors, sockets, reg, sessionId, grantId, client } = await setup(t);
	const write = { path: "report.md", content: "hello\nneedle\n" };
	assert.equal((await call("local_write", write)).success, false);
	await assert.rejects(access(join(root, write.path)), { code: "ENOENT" });
	const interrupted = randomUUID();
	await invocationStore.claim(interrupted);
	send("local_write", write, { approved: true, invocationId: interrupted });
	await until(() => errors.includes("invocation_result_unknown"));
	await assert.rejects(access(join(root, write.path)), { code: "ENOENT" });
	const invocationId = randomUUID();
	const first = await call("local_write", write, { approved: true, invocationId });
	assert.equal(first.success, true, first.error);
	assert.equal(JSON.parse(first.output).operation, "create");
	const read = JSON.parse((await call("local_read", { path: write.path })).output);
	assert.equal(read.content, write.content);
	assert.equal((await call("local_read", { path: write.path }, { sessionId: randomUUID() })).success, false);
	const glob = await call("local_glob", { pattern: "**/*.md" });
	assert.deepEqual(JSON.parse(glob.output).files, [write.path]);
	const grep = await call("local_grep", { pattern: "needle", path: "." });
	assert.equal(JSON.parse(grep.output).matches[0].path, write.path);
	const edit = { path: write.path, oldString: "hello", newString: "world", expectedRevision: read.revision };
	assert.equal((await call("local_edit", edit, { approved: true })).success, true);
	assert.match((await call("local_edit", edit, { approved: true })).error, /stale_revision/);
	sockets[0].close(1006);
	await until(() => sockets.length === 2 && client.connectionState === "connected");
	assert.deepEqual(await call("local_write", write, { approved: true, invocationId, replay: true }), first);
	assert.equal(await readFile(join(root, write.path), "utf8"), "world\nneedle\n");
	await reg.dispose();
	assert.deepEqual(
		sockets
			.at(-1)
			.frames.filter((frame) => frame.type === "tools.replace")
			.at(-1).tools,
		[],
	);
	const next = await client.registerLocalTools({ root, sessionId });
	assert.deepEqual([...next.names].sort(), ["local_glob", "local_grep", "local_read"]);
	assert.equal((await call("local_read", { path: write.path }, { grantId })).success, false);
	await next.dispose();
});

test("授权后目录被替换时读写都必须重新授权", async (t) => {
	const { root, call, fixture } = await setup(t);
	await rename(root, join(fixture, "old-project"));
	await mkdir(root);
	await writeFile(join(root, "file"), "new root");
	assert.equal((await call("local_read", { path: "file" })).success, false);
	assert.equal((await call("local_write", { path: "other", content: "x" }, { approved: true })).success, false);
	await assert.rejects(access(join(root, "other")), { code: "ENOENT" });
});

async function availablePort() {
	const server = createServer();
	await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
	const port = server.address().port;
	await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
	return port;
}

test("Node 的 pnpm dev 在批准一次后持续运行，停止按原作业、会话和批准派发", async (t) => {
	const { root, send, call, sockets, reg, client, grantId, sessionId } = await setup(t);
	if (!reg.names.includes("local_bash")) return t.skip("本机工作区 Shell 隔离不可用");
	const port = await availablePort();
	const url = `http://127.0.0.1:${port}`;
	await writeFile(
		join(root, "package.json"),
		JSON.stringify({ name: "local-demo", scripts: { dev: "node serve.cjs" } }),
	);
	await writeFile(
		join(root, "serve.cjs"),
		`const fs = require("node:fs");
fs.appendFileSync("boot-count", "1");
const waiting = setInterval(() => {
  if (!fs.existsSync("listen-now")) return;
  clearInterval(waiting);
  require("node:http").createServer((_, res) => res.end("ready")).listen(${port}, "127.0.0.1", () => console.log("listening"));
}, 25);`,
	);
	const args = { command: "pnpm dev", run_in_background: true, port };
	assert.equal((await call("local_bash", args)).success, false);
	assert.equal((await call("local_bash", args, { approved: true, expiresAt: "2000-01-01T00:00:00Z" })).success, false);
	await assert.rejects(fetch(url));
	const invocationId = randomUUID();
	const frame = { approved: true, invocationId, turnId: randomUUID(), callId: randomUUID() };
	const firstReceipt = send("local_bash", args, frame);
	const boot = join(root, "boot-count");
	const ready = join(root, "listen-now");
	await until(() => existsSync(boot), 800);
	assert.equal(firstReceipt(), undefined);
	await assert.rejects(fetch(url));
	sockets[0].close(1006);
	await until(() => sockets.length === 2 && client.connectionState === "connected");
	const replay = call("local_bash", {}, { ...frame, replay: true });
	await writeFile(ready, "");
	const started = await replay;
	assert.equal(started.success, true, started.error);
	const job = JSON.parse(started.output);
	assert.equal(job.url, url, started.output);
	assert.equal(await (await fetch(job.url)).text(), "ready");
	assert.equal(await readFile(boot, "utf8"), "1");
	assert.deepEqual(await call("local_bash", {}, { ...frame, replay: true }), started);
	const { jobs } = JSON.parse((await call("local_bash", { action: "list" })).output);
	assert.deepEqual(
		jobs.map((row) => row.job_id),
		[job.job_id],
	);
	const logs = await call("local_bash", { action: "logs", job_id: job.job_id });
	assert.match(JSON.parse(logs.output).stdout, /listening/);
	const stop = { action: "stop", job_id: job.job_id };
	const socket = sockets.at(-1);
	const previewId = randomUUID();
	socket.deliver({
		type: "tool.preview",
		invocationId: previewId,
		name: "local_bash",
		grantId,
		sessionId,
		arguments: stop,
		expiresAt: new Date(Date.now() + 30_000).toISOString(),
	});
	await until(() =>
		socket.frames.find((frame) => frame.type === "tool.preview.result" && frame.invocationId === previewId),
	);
	const preview = socket.frames.find(
		(frame) => frame.type === "tool.preview.result" && frame.invocationId === previewId,
	);
	assert.deepEqual(preview.preview, { command: args.command, cwd: root });
	assert.equal((await call("local_bash", stop)).success, false);
	assert.equal(await (await fetch(url)).text(), "ready");
	assert.equal((await call("local_bash", stop, { approved: true })).success, true);
	await assert.rejects(fetch(url));

	// Expiry also cancels an approved start that has not reached its listener.
	await Promise.all([rm(boot), rm(ready)]);
	const expiring = call("local_bash", args, {
		approved: true,
		expiresAt: new Date(Date.now() + 3_000).toISOString(),
	});
	await until(() => existsSync(boot), 400);
	assert.equal((await expiring).success, false);
	// Revoking a grant while another accepted start waits for its port must cancel it.
	await rm(boot);
	const pending = call("local_bash", args, { approved: true });
	await until(() => existsSync(boot), 800);
	await reg.dispose();
	assert.equal((await pending).success, false);
	await writeFile(ready, "");
	await assert.rejects(fetch(url));
});
