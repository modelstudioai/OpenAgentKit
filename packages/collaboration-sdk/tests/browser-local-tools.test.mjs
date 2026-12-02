import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createNodeClient } from "@openagentkit/collaboration-sdk/node";
import { chromium } from "playwright-core";
import { Socket, until } from "./fixtures/socket.mjs";

const executablePath = process.env.COLLAB_TEST_CHROME;

// Serve the same unbundled Demo and relative Worker URLs as the standalone SDK consumer.
async function openToolsPage(t) {
	const device = { deviceId: randomUUID(), groupId: randomUUID(), scopes: ["tools"] };
	const sessionId = randomUUID();
	const files = new Map([
		["/", "../demo/index.html"],
		["/app.mjs", "../demo/app.mjs"],
		["/sdk.mjs", "../dist/browser.js"],
		["/browser-search-worker.js", "../dist/browser-search-worker.js"],
	]);
	const server = createServer(async (req, res) => {
		const path = new URL(req.url, "http://localhost").pathname;
		if (path === "/config.json") return res.end(JSON.stringify({ centerUrl: url }));
		if (path === "/v1/pair") return res.end(JSON.stringify({ data: { ...device, token: "test-device" } }));
		const file = files.get(path);
		if (!file) return res.writeHead(404).end();
		res.writeHead(200, { "Content-Type": path === "/" ? "text/html;charset=utf-8" : "text/javascript" });
		res.end(await readFile(new URL(file, import.meta.url)));
	});
	await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
	t.after(() => new Promise((resolve) => server.close(resolve)));
	const url = `http://127.0.0.1:${server.address().port}`;
	const browser = await chromium.launch({ executablePath });
	t.after(() => browser.close());
	const page = await browser.newPage();
	const frames = [];
	let socket;
	await page.routeWebSocket("**/v1/runtime", (route) => {
		socket = route;
		route.onMessage((raw) => {
			const frame = JSON.parse(raw);
			frames.push(frame);
			switch (frame.type) {
				case "authenticate":
					route.send(
						JSON.stringify({
							type: "ready",
							protocol: "1",
							...device,
							capabilities: ["connectionBoundTools", "sessionScopedLocalTools"],
						}),
					);
					break;
				case "tools.replace":
					route.send(JSON.stringify({ type: "tools.registered" }));
					break;
				case "tool.result":
					route.send(JSON.stringify({ type: "tool.ack", invocationId: frame.invocationId }));
					break;
			}
		});
	});
	await page.addInitScript(() => {
		// The page owns the chooser. Return a real, cloneable Chromium directory handle to the same SDK entry.
		window.showDirectoryPicker = async () =>
			(await navigator.storage.getDirectory()).getDirectoryHandle("project", { create: true });
	});
	await page.goto(`${url}/?role=tools`);
	await page.locator("#code").fill("local-demo");
	await page.getByRole("button", { name: "配对", exact: true }).click();
	await page.waitForFunction(() => document.querySelector("#status").textContent === "connected");
	const tools = () =>
		frames
			.filter((f) => f.type === "tools.replace")
			.at(-1)
			?.tools.filter((t) => t.localScopes) ?? [];
	const grant = () => tools()[0]?.localScopes[0].grantId;
	async function select(write) {
		const previous = grant();
		await page.locator("#workspace-session").fill(sessionId);
		await page.locator("#allow-write").setChecked(write);
		await page.locator("#choose-directory").click();
		await until(() => grant() && grant() !== previous);
	}
	async function call(name, args, options = {}) {
		const invocationId = options.invocationId ?? randomUUID();
		const position = frames.length;
		socket.send(
			JSON.stringify({
				type: "tool.invoke",
				name: `local_${name}`,
				arguments: args,
				sessionId,
				grantId: grant(),
				invocationId,
				callId: randomUUID(),
				turnId: randomUUID(),
				approved: true,
				expiresAt: new Date(Date.now() + 20000).toISOString(),
				replay: false,
				...options,
			}),
		);
		const receipt = () =>
			frames.slice(position).find((f) => f.type === "tool.result" && f.invocationId === invocationId);
		await until(receipt, 1200);
		const frame = receipt();
		return frame.success ? { ok: true, data: JSON.parse(frame.output) } : { ok: false, error: JSON.parse(frame.error) };
	}
	return { page, select, tools, call, grant };
}

async function nodeWorkspace(t, root) {
	const sessionId = randomUUID();
	const device = { deviceId: randomUUID(), groupId: randomUUID(), scopes: ["tools"] };
	let socket;
	const client = createNodeClient({
		baseUrl: "http://127.0.0.1",
		createSocket: () => {
			socket = new Socket({ ...device, capabilities: ["connectionBoundTools", "sessionScopedLocalTools"] });
			return socket;
		},
	});
	await client.registerLocalTools({ sessionId, root, writableRoots: [root] });
	await client.connect({ ...device, token: "test-device" });
	t.after(() => client.disconnect());
	const grantId = socket.frames.find((f) => f.type === "tools.replace").tools[0].localScopes[0].grantId;
	return async (name, args) => {
		const invocationId = randomUUID();
		socket.deliver({
			type: "tool.invoke",
			name: `local_${name}`,
			sessionId,
			grantId,
			invocationId,
			turnId: randomUUID(),
			callId: randomUUID(),
			arguments: args,
			approved: true,
			replay: false,
			expiresAt: new Date(Date.now() + 20000).toISOString(),
		});
		const result = () => socket.frames.find((f) => f.type === "tool.result" && f.invocationId === invocationId);
		await until(result);
		const frame = result();
		return frame.success ? { ok: true, data: JSON.parse(frame.output) } : { ok: false, error: JSON.parse(frame.error) };
	};
}

test("浏览器目录 Demo：真实句柄与 Worker、Node 文件合同、授权和刷新后的回执", {
	skip: !executablePath,
	timeout: 65000,
}, async (t) => {
	const { page, select, tools, call, grant } = await openToolsPage(t);
	const root = await mkdtemp(join(tmpdir(), "local-tools-parity-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const node = await nodeWorkspace(t, root);
	const large = `${"x".repeat(32767)}€\r\n${"y".repeat(32769)}\n最后一行`;
	await writeFile(join(root, "large.txt"), large);
	await page.evaluate(async (text) => {
		const dir = await window.showDirectoryPicker();
		const file = await dir.getFileHandle("large.txt", { create: true });
		const writer = await file.createWritable();
		await writer.write(text);
		await writer.close();
	}, large);
	await select(false);
	assert.deepEqual(
		tools()
			.map((t) => t.name)
			.sort(),
		["local_glob", "local_grep", "local_read"],
	);
	const oldGrant = grant();
	await select(true);
	assert.deepEqual(
		tools()
			.map((t) => t.name)
			.sort(),
		["local_edit", "local_glob", "local_grep", "local_read", "local_write"],
	);
	assert.equal((await call("read", { path: "large.txt" }, { grantId: oldGrant })).error.code, "permission_denied");
	assert.equal(
		(await call("read", { path: "large.txt" }, { sessionId: randomUUID() })).error.code,
		"permission_denied",
	);
	assert.equal(
		(await call("write", { path: "report.md", content: "wrong" }, { approved: false })).error.code,
		"permission_denied",
	);

	async function parity(name, args, options) {
		const actual = await call(name, args, options);
		const expected = await node(name, args);
		assert.deepEqual(actual, expected, JSON.stringify({ name, path: args.path }));
		return actual;
	}
	const createId = randomUUID();
	const args = { path: "report.md", content: "\uFEFFneedle\r\nneedle\r\n最后一行" };
	const created = await parity("write", args, { invocationId: createId });
	assert.equal(created.data.operation, "create");
	const first = await parity("read", { path: "large.txt", limit: 1 });
	assert.deepEqual(first.data.truncated_lines, [1]);
	assert.equal(first.data.next_offset, 2);
	const last = await parity("read", { path: "large.txt", offset: 3 });
	assert.equal(last.data.content, "最后一行");
	assert.equal(last.data.revision, first.data.revision);
	const report = await parity("read", { path: "report.md" });
	const matches = await parity("grep", { pattern: "needle", literal: true });
	assert.equal(matches.data.matches.length, 2);
	assert.deepEqual(matches.data.skipped, { files: { too_large: 1 } });
	await parity("grep", { path: "large.txt", pattern: "needle" });
	await parity("glob", { pattern: "**/*.{md,txt}" });
	const names = Array.from({ length: 102 }, (_, index) => `entry-${String(index).padStart(3, "0")}.TXT`);
	await Promise.all(names.map((name) => writeFile(join(root, name), "")));
	await page.evaluate(async (names) => {
		const dir = await window.showDirectoryPicker();
		await Promise.all(names.map((name) => dir.getFileHandle(name, { create: true })));
	}, names);
	const matchesGlob = await parity("glob", { pattern: "entry-*.txt" });
	const firstPage = await parity("glob", { pattern: "entry-*" });
	assert.equal(firstPage.data.files.length, 100);
	assert.deepEqual(
		(await parity("glob", { pattern: "entry-*", cursor: firstPage.data.next_cursor })).data.files,
		names.slice(100),
	);
	if (process.platform === "darwin" || process.platform === "win32") assert.equal(matchesGlob.data.files.length, 100);
	const edit = { path: "report.md", expectedRevision: report.data.revision, oldString: "needle", newString: "updated" };
	assert.equal((await parity("edit", edit)).error.reason, "match_not_unique");
	assert.equal((await parity("edit", { ...edit, oldString: "not found" })).error.reason, "match_not_found");
	const unique = { ...edit, oldString: "needle\r\n最后一行" };
	assert.equal((await parity("edit", unique)).data.operation, "update");
	assert.equal((await parity("edit", unique)).error.reason, "stale_revision");
	assert.equal((await call("read", { path: "../secret" })).error.code, "out_of_scope");

	// SDK grants are page-bound; durable receipts survive a refresh without executing the write a second time.
	const prior = grant();
	await page.reload();
	await page.waitForFunction(() => document.querySelector("#status").textContent === "connected");
	assert.deepEqual(tools(), []);
	assert.deepEqual(await call("write", args, { invocationId: createId, replay: true, grantId: prior }), created);
	assert.equal((await call("read", { path: "report.md" }, { grantId: prior })).error.code, "permission_denied");
	await select(true);
	assert.match((await call("read", { path: "report.md" })).data.content, /updated/);
	// Hold the same origin-wide write lock as another tab. Revoking a grant must cancel its queued write.
	await page.evaluate(() => {
		const acquired = Promise.withResolvers();
		const release = Promise.withResolvers();
		window.releaseFileLock = release.resolve;
		void navigator.locks.request("openagentkit.directory-tools.write", async () => {
			acquired.resolve();
			await release.promise;
		});
		return acquired.promise;
	});
	const queued = call("write", { path: "revoked.md", content: "must not be committed" });
	await page.waitForFunction(async () => (await navigator.locks.query()).pending.length > 0);
	const handleGrant = grant();
	await page.locator("#revoke-directory").click();
	await until(() => tools().length === 0);
	await page.evaluate(() => window.releaseFileLock());
	assert.equal((await queued).error.code, "cancelled");
	assert.equal(
		await page.evaluate(async () => {
			try {
				await (await window.showDirectoryPicker()).getFileHandle("revoked.md");
				return true;
			} catch (error) {
				if (error.name !== "NotFoundError") throw error;
				return false;
			}
		}),
		false,
	);
	assert.equal((await call("write", args, { grantId: handleGrant })).error.code, "permission_denied");
});

test("浏览器新建中途撤权时保留部分创建回执，读取版本后可以恢复写入", {
	skip: !executablePath,
}, async (t) => {
	const { page, select, tools, call } = await openToolsPage(t);
	await select(true);
	const path = "interrupted.md";
	await page.evaluate((path) => {
		const prototype = FileSystemFileHandle.prototype;
		const createWritable = prototype.createWritable;
		prototype.createWritable = function (...args) {
			if (this.name !== path) return createWritable.apply(this, args);
			return new Promise((_, reject) => {
				window.rejectFixtureWrite = () => {
					prototype.createWritable = createWritable;
					reject(new DOMException("fixture write interrupted", "NoModificationAllowedError"));
				};
			});
		};
	}, path);
	const pending = call("write", { path, content: "restore later" });
	try {
		await page.waitForFunction(() => typeof window.rejectFixtureWrite === "function");
		await page.locator("#revoke-directory").click();
		await until(() => tools().length === 0);
	} finally {
		await page.evaluate(() => window.rejectFixtureWrite?.());
	}
	const result = await pending;
	assert.equal(result.ok, false);
	assert.equal(result.error.code, "conflict");
	assert.equal(result.error.reason, "partial_create");

	await select(true);
	const current = await call("read", { path });
	assert.equal(current.ok, true);
	assert.equal(current.data.content, "");
	const updated = await call("write", { path, content: "restored", expectedRevision: current.data.revision });
	assert.equal(updated.ok, true);
	assert.equal(updated.data.operation, "update");
});
