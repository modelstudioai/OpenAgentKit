import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLocalFileTools } from "@openagentkit/collaboration-sdk/node";

async function project(t) {
	const root = await realpath(await mkdtemp(join(tmpdir(), "kit-pages-")));
	t.after(() => rm(root, { recursive: true, force: true }));
	const sdk = createLocalFileTools({ root });
	return { root, run: (name, args) => sdk.execute({ name, arguments: args }) };
}
function success(result) {
	assert.ok(result.ok, JSON.stringify(result));
	return result.data;
}

test("大文件分页保留全文版本、原始换行和正确的下一行号，标明截断行", async (t) => {
	const { root, run } = await project(t);
	const first = "\uFEFF开头\r\n";
	// LF 与前面的 CR 恰好落于不同输入块，长行 8 KiB 的截断点在多字节字符中间。
	const long = `x${"中".repeat(24000)}\r\n`;
	const padding = `${"a".repeat(32 * 1024 - Buffer.byteLength(first) - 1)}\r\n`;
	const last = "正文🦊";
	const bytes = Buffer.from(first + padding + long + last);
	const revision = createHash("sha256").update(bytes).digest("hex");
	await writeFile(join(root, "mixed.txt"), bytes);
	const read = async (offset, limit) => success(await run("read", { path: "mixed.txt", offset, limit }));
	assert.deepEqual(await read(1, 1), { path: "mixed.txt", content: first, revision, next_offset: 2 });
	assert.deepEqual(await read(2, 2), {
		path: "mixed.txt",
		content: `${"a".repeat(8192)}\r\nx${"中".repeat(2730)}\r\n`,
		revision,
		truncated_lines: [2, 3],
		next_offset: 4,
	});
	assert.deepEqual(await read(4, 1), { path: "mixed.txt", content: last, revision, next_offset: null });
	assert.deepEqual(await read(20, 1), { path: "mixed.txt", content: "", revision, next_offset: null });
});

test("按 content 字节预算翻页，空行保留，跨块 UTF-8 能解码", async (t) => {
	const { root, run } = await project(t);
	const line = `${"x".repeat(8191)}\n`;
	const body = `${line.repeat(3) + "z".repeat(8191)}文\n${line.repeat(8)}\n`;
	await writeFile(join(root, "pages"), body);
	const first = success(await run("read", { path: "pages" }));
	assert.equal(first.next_offset, 9);
	assert.deepEqual(first.truncated_lines, [4]);
	assert.ok(Buffer.byteLength(first.content) <= 64 * 1024);
	const second = success(await run("read", { path: "pages", offset: first.next_offset }));
	assert.equal(second.content, `${line.repeat(4)}\n`);
	assert.equal(second.next_offset, null);
	assert.equal(second.revision, first.revision);
});

test("页窗口之外的坏 UTF-8 或 NUL 也会使读取失败", async (t) => {
	const { root, run } = await project(t);
	for (const tail of [Buffer.of(0), Buffer.of(0xe4, 0xb8)]) {
		await writeFile(join(root, "bad"), Buffer.concat([Buffer.from("first\n"), Buffer.alloc(70000, 97), tail]));
		const result = await run("read", { path: "bad", limit: 1 });
		assert.equal(result.error?.code, "not_text");
	}
});

test("grep 汇总扫描遗漏，显式单文件沿用错误，不暴露被跳过的路径", async (t) => {
	const { root, run } = await project(t);
	await writeFile(join(root, "large"), "x".repeat(65537));
	await writeFile(join(root, "binary"), Buffer.of(0));
	await writeFile(join(root, "found"), "target\n");
	const matches = success(await run("grep", { pattern: "target" }));
	assert.deepEqual(matches, {
		matches: [{ path: "found", line: 1, text: "target" }],
		truncated: false,
		skipped: { files: { not_text: 1, too_large: 1 } },
	});
	assert.equal((await run("grep", { pattern: "target", path: "large" })).error?.code, "too_large");
	await writeFile(join(root, "many"), "target\n".repeat(101));
	const truncated = success(await run("grep", { pattern: "target" }));
	assert.equal(truncated.truncated, true);
	assert.deepEqual(truncated.skipped, matches.skipped);
});

test("grep 将目录权限遗漏与文件权限遗漏分别计数", {
	skip: process.platform === "win32" || process.getuid?.() === 0,
}, async (t) => {
	const { root, run } = await project(t);
	const blocked = join(root, "dir");
	const file = join(root, "file");
	await mkdir(blocked);
	await writeFile(file, "target");
	await chmod(blocked, 0);
	await chmod(file, 0);
	try {
		const result = success(await run("grep", { pattern: "target" }));
		assert.deepEqual(result.skipped, { files: { permission_denied: 1 }, directories: { permission_denied: 1 } });
		assert.equal(result.truncated, false);
		assert.equal((await run("grep", { pattern: "target", path: "file" })).error?.code, "permission_denied");
		assert.equal((await run("grep", { pattern: "target", path: "dir" })).error?.code, "permission_denied");
	} finally {
		await chmod(blocked, 0o700);
		await chmod(file, 0o600);
	}
});
