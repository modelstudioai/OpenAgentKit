import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFileInvocationStore, createNodeClient } from "../dist/node.js";
import { Socket, until } from "./fixtures/socket.mjs";

test("重连重发已记录的工具结果，结果未知的回放不执行", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "collab-sdk-journal-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const device = { groupId: randomUUID(), deviceId: randomUUID(), scopes: ["tools"] };
	const credential = { ...device, token: `cd_${"f".repeat(64)}` };
	const sockets = [];
	const errors = [];
	let executions = 0;
	const client = createNodeClient({
		baseUrl: "http://127.0.0.1",
		createSocket: () => {
			const socket = new Socket(device);
			sockets.push(socket);
			return socket;
		},
		invocationStore: createFileInvocationStore(directory),
		onError: (error) => errors.push(error.message),
	});
	t.after(() => client.disconnect());
	await client.registerTool({
		name: "sample",
		description: "运行本地只读工具",
		inputSchema: { type: "object", additionalProperties: false },
		execute: () => ({ executions: ++executions }),
	});
	await client.connect(credential);
	const invocation = {
		type: "tool.invoke",
		name: "sample",
		invocationId: randomUUID(),
		sessionId: randomUUID(),
		turnId: randomUUID(),
		callId: randomUUID(),
		arguments: {},
		replay: false,
	};
	sockets[0].deliver(invocation);
	await until(() => sockets[0].frames.some((frame) => frame.type === "tool.result"));
	assert.equal(executions, 1);
	sockets[0].close(1006);
	await until(() => sockets.length === 2 && client.connectionState === "connected");
	sockets[1].deliver({ ...invocation, replay: true });
	await until(() => sockets[1].frames.some((frame) => frame.type === "tool.result"));
	assert.deepEqual(
		sockets[1].frames.find((frame) => frame.type === "tool.result"),
		sockets[0].frames.find((frame) => frame.type === "tool.result"),
	);
	sockets[1].deliver({ ...invocation, invocationId: randomUUID(), replay: true });
	await until(() => errors.includes("invocation_result_unknown"));
	assert.equal(executions, 1);
	assert.equal(sockets[1].frames.filter((frame) => frame.type === "tool.result").length, 1);
	sockets[1].close(1008);
	assert.equal(client.connectionState, "disconnected");
});

test("大量转义字符的读回执按实际帧大小分页，游标连续且每页保留全文版本", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "collab-wire-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const sessionId = randomUUID();
	const device = { groupId: randomUUID(), deviceId: randomUUID(), scopes: ["tools"] };
	let socket;
	const client = createNodeClient({
		baseUrl: "http://127.0.0.1",
		createSocket: () => {
			socket = new Socket({ ...device, capabilities: ["sessionScopedLocalTools"] });
			return socket;
		},
	});
	await client.registerLocalTools({ root: directory, sessionId });
	await client.connect({ ...device, token: "test-device" });
	t.after(() => client.disconnect());
	const grantId = socket.frames.find((f) => f.type === "tools.replace").tools[0].localScopes[0].grantId;
	const lines = Array.from({ length: 90 }, (_, i) => `${i}\t${'"🧪'.repeat(100)}\r\n`);
	const text = lines.join("");
	await writeFile(join(directory, "escaped.txt"), text);
	const revision = createHash("sha256").update(text).digest("hex");
	let offset = 1;
	let pages = 0;
	let received = "";
	while (offset !== null) {
		const invocationId = randomUUID();
		socket.deliver({
			type: "tool.invoke",
			name: "local_read",
			sessionId,
			invocationId,
			grantId,
			turnId: randomUUID(),
			callId: randomUUID(),
			arguments: { path: "escaped.txt", offset },
			expiresAt: new Date(Date.now() + 10000).toISOString(),
			replay: false,
		});
		const receipt = () => socket.frames.find((f) => f.type === "tool.result" && f.invocationId === invocationId);
		await until(receipt);
		const frame = receipt();
		assert.ok(frame.success, frame.error);
		assert.ok(frame.output.length <= 30000 && Buffer.byteLength(JSON.stringify(frame)) <= 65536);
		const page = JSON.parse(frame.output);
		assert.equal(page.revision, revision);
		assert.ok(page.next_offset === null || page.next_offset > offset);
		assert.equal(
			page.content,
			lines.slice(offset - 1, page.next_offset === null ? lines.length : page.next_offset - 1).join(""),
		);
		offset = page.next_offset;
		received += page.content;
		pages++;
	}
	assert.ok(pages > 1);
	assert.equal(received, text);
});
