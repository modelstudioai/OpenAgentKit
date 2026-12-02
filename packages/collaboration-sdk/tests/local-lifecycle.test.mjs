import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { BrowserCollaborationClient, createBrowserClient } from "../dist/browser.js";
import { createNodeClient } from "../dist/node.js";
import { Socket } from "./fixtures/socket.mjs";

async function temporaryDirectory(t) {
	const path = await mkdtemp(join(tmpdir(), "kit-local-lifecycle-"));
	t.after(() => rm(path, { recursive: true, force: true }));
	return realpath(path);
}

test("符号链接工作区只登记位于别名根或实际根内的可写目录", async (t) => {
	const directory = await temporaryDirectory(t);
	const root = join(directory, "physical", "project");
	const alias = join(directory, "selected");
	const outside = join(directory, "project", "notes");
	await mkdir(join(root, "notes"), { recursive: true });
	await mkdir(outside, { recursive: true });
	await symlink(root, alias, process.platform === "win32" ? "junction" : "dir");
	const client = createNodeClient({ baseUrl: "http://127.0.0.1" });
	const sessionId = randomUUID();

	await assert.rejects(client.registerLocalTools({ sessionId, root: alias, writableRoots: [outside] }), {
		code: "out_of_scope",
	});
	for (const writable of [join(alias, "notes"), join(root, "notes")]) {
		const registration = await client.registerLocalTools({ sessionId, root: alias, writableRoots: [writable] });
		assert.ok(registration.names.includes("local_write"));
		await registration.dispose();
	}
});

test("显式断开使两端正在检查目录的登记失效，重连只发布新授权", async (t) => {
	const root = await temporaryDirectory(t);
	for (const [name, factory] of [
		["Browser", createBrowserClient],
		["Node", createNodeClient],
	]) {
		await t.test(name, async () => {
			const device = { groupId: randomUUID(), deviceId: randomUUID(), scopes: ["tools"] };
			let socket;
			const client = factory({
				baseUrl: "http://127.0.0.1",
				createSocket: () => {
					socket = new Socket({ ...device, capabilities: ["sessionScopedLocalTools"] });
					return socket;
				},
			});
			const sessionId = randomUUID();
			const permission = Promise.withResolvers();
			const options =
				name === "Browser"
					? {
							sessionId,
							directoryHandle: { name: "fixture", kind: "directory", queryPermission: () => permission.promise },
						}
					: { sessionId, root };
			await client.connect({ ...device, token: "fixture-only" });
			try {
				const pending = assert.rejects(client.registerLocalTools(options), { code: "connection_closed" });
				await client.disconnect();
				permission.resolve("granted");
				await pending;
				await client.connect();
				assert.deepEqual(socket.frames.find((frame) => frame.type === "tools.replace").tools, []);
				const registration = await client.registerLocalTools(options);
				assert.ok(registration.names.includes("local_read"));
			} finally {
				await client.disconnect();
			}
		});
	}
});

test("清理失败时两次关闭都等待已开始的撤权任务，再返回失败", async () => {
	class TestClient extends BrowserCollaborationClient {
		bind(cleanup) {
			const read = {
				name: "local_read",
				description: "fixture",
				inputSchema: { type: "object" },
				execute: () => null,
			};
			return this.bindLocalTools(randomUUID(), "fixture", [read], this.localRegistrationSignal, cleanup);
		}
	}
	const client = new TestClient({ baseUrl: "http://127.0.0.1" });
	const held = Promise.withResolvers();
	const failed = new Error("fixture cleanup failure");
	const registration = await client.bind(() => held.promise);
	await client.bind(async () => {
		throw failed;
	});
	const disposal = registration.dispose();
	const closing = Promise.allSettled([client.disconnect(), client.disconnect()]);
	let finished = false;
	void closing.then(() => {
		finished = true;
	});
	try {
		await setImmediate();
		assert.equal(finished, false);
	} finally {
		held.resolve();
		await disposal;
	}
	for (const result of await closing) {
		assert.equal(result.status, "rejected");
		assert.ok(result.reason instanceof AggregateError);
		assert.deepEqual(result.reason.errors, [failed]);
	}
});
