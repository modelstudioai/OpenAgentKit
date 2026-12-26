// 对 npm install 后的 tarball 做独立进程验收，避免工作区软链接隐藏缺失依赖。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";

const install = resolve(process.argv[2]);
const dir = join(install, "node_modules", "@openagentkit", "local-tools");
const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
const bin = join(dir, pkg.bin["kit-local-tools"]);
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const { port } = probe.address();
probe.close();
await once(probe, "close");
const origin = "https://app.example";
const base = `http://127.0.0.1:${port}`;
const temp = await mkdtemp(join(tmpdir(), "kit-cli-"));
const marker = "temporary local data";
const codePattern = /^(?:连接码|Connection code) (\d{8})\b/;
const child = spawn(process.execPath, [bin, "start", "--origin", origin, "--workspace", temp, "--port", String(port)], {
	cwd: temp,
	env: { ...process.env, HOME: temp, USERPROFILE: temp },
	stdio: ["ignore", "pipe", "inherit"],
});
const timeout = setTimeout(() => child.kill(), 15000);

async function send(path, data, token) {
	const response = await fetch(base + path, {
		method: "POST",
		headers: {
			Origin: origin,
			"Content-Type": "application/json",
			...(token ? { Authorization: `Bearer ${token}` } : {}),
		},
		body: JSON.stringify(data),
	});
	assert.equal(response.status, 200);
	return response.json();
}

try {
	await writeFile(join(temp, "note.md"), marker);
	const lines = createInterface({ input: child.stdout });
	const iterator = lines[Symbol.asyncIterator]();
	assert.ok((await iterator.next()).value?.includes(base));
	const code = codePattern.exec((await iterator.next()).value)?.[1];
	assert.ok(code);
	const { token } = await send("/connect", { code });
	assert.ok(token);
	const rpc = async (input) => (await send("/rpc", input, token)).data;
	const { tools } = await rpc({ op: "list" });
	assert.ok(tools.some((tool) => tool.id === "read"));
	const sessionId = "cli-check";
	const binding = await rpc({ op: "bind", sessionId, ids: ["read", "write"], automatic: true });
	assert.equal(binding.inferredWriteProtection, true);
	const scope = {
		bindingId: binding.bindingId,
		turnEventId: "turn",
		writeTarget: { location: "local", path: "note.md", source: "inferred" },
	};
	const result = await rpc({
		op: "execute",
		sessionId,
		...scope,
		approved: false,
		call: { request_event_id: "event", call_id: "call", name: "kit_local_read", arguments: { path: "note.md" } },
	});
	assert.deepEqual(result, {
		is_error: false,
		output: marker,
		read_proof: { complete: true, bytes: Buffer.byteLength(marker) },
	});
	const write = await rpc({
		op: "execute",
		sessionId,
		...scope,
		approved: false,
		call: {
			request_event_id: "write-event",
			call_id: "write-call",
			name: "kit_local_write",
			arguments: { path: "note.md", content: "unapproved" },
		},
	});
	assert.equal(write.is_error, true);
	assert.equal(await readFile(join(temp, "note.md"), "utf8"), marker);
	await rpc({ op: "disconnect" });
	assert.ok((await iterator.next()).value?.includes(base));
	assert.ok(codePattern.test((await iterator.next()).value));
	process.stdout.write("独立安装包已通过连接、绑定、读取、自动推断写入保护和断开验收。\n");
} finally {
	clearTimeout(timeout);
	if (child.exitCode === null && !child.signalCode) {
		child.kill();
		await once(child, "exit");
	}
	await rm(temp, { recursive: true, force: true });
}
