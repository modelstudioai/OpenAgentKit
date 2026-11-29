import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createFileInvocationStore, createNodeClient } from "../dist/node.js";

class Socket extends EventTarget {
	readyState = 0;
	frames = [];

	constructor(device) {
		super();
		this.device = device;
		queueMicrotask(() => {
			this.readyState = 1;
			this.dispatchEvent(new Event("open"));
		});
	}
	send(raw) {
		const frame = JSON.parse(raw);
		this.frames.push(frame);
		let reply;
		switch (frame.type) {
			case "authenticate":
				reply = { type: "ready", protocol: "1", ...this.device };
				break;
			case "tools.replace":
				reply = { type: "tools.registered" };
				break;
			case "tool.result":
				reply = { type: "tool.ack", invocationId: frame.invocationId };
				break;
			default:
				throw new Error("unexpected frame");
		}
		queueMicrotask(() => this.deliver(reply));
	}
	deliver(data) {
		this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
	}
	close(code = 1000) {
		this.readyState = 3;
		this.dispatchEvent(Object.assign(new Event("close"), { code }));
	}
}

async function until(check) {
	for (let i = 0; i < 100; i++) {
		if (check()) return;
		await delay(10);
	}
	throw new Error("Timed out waiting for frame");
}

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
