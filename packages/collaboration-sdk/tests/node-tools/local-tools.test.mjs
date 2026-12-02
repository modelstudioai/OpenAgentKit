import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bindLocalReadWorkspace, createLocalFileTools } from "@openagentkit/collaboration-sdk/node";

async function fixture(t) {
	const dir = await mkdtemp(join(tmpdir(), "kit-local-tools-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const root = join(dir, "root");
	const outside = join(dir, "root-sibling");
	const writable = join(root, "drafts");
	await Promise.all([mkdir(writable, { recursive: true }), mkdir(outside)]);
	return { root, outside, writable };
}

function call(tools, name, args, signal) {
	return tools.execute({ name, arguments: args, signal });
}

async function result(tools, name, args) {
	const response = await call(tools, name, args);
	assert.ok(response.ok, JSON.stringify(response));
	return response.data;
}

async function denied(tools, name, args, code, signal) {
	const response = await call(tools, name, args, signal);
	assert.equal(response.ok, false);
	assert.equal(response.error.code, code);
	return response.error.message;
}

test("read 逐页返回指定文件，错误不包含根目录或其他文件内容", async (t) => {
	const { root, outside } = await fixture(t);
	const filename = join(root, "note.txt");
	const privateFile = join(outside, "private.txt");
	await Promise.all([
		writeFile(filename, "\uFEFF第一行\r\n第二行\n第三行"),
		writeFile(privateFile, "private marker"),
		writeFile(join(root, "binary"), Buffer.of(0, 255)),
		writeFile(join(root, "big"), "a".repeat(64 * 1024 + 1)),
	]);
	await symlink(privateFile, join(root, "outside.txt"));
	await symlink(filename, join(root, "inside.txt"));
	const tools = createLocalFileTools({ root });
	assert.deepEqual(
		tools.definitions.map(({ name }) => name),
		["glob", "grep", "read"],
	);
	assert.deepEqual(tools.definitions.find(({ name }) => name === "read").parameters.required, ["path"]);
	const first = await result(tools, "read", { path: filename, limit: 2 });
	assert.deepEqual(first, {
		path: "note.txt",
		content: "\uFEFF第一行\r\n第二行\n",
		next_offset: 3,
		revision: first.revision,
	});
	assert.match(first.revision, /^[a-f0-9]{64}$/);
	assert.deepEqual(await result(tools, "read", { path: "inside.txt", offset: 3 }), {
		...first,
		path: "inside.txt",
		content: "第三行",
		next_offset: null,
	});
	assert.equal(await result(tools, "read_local_file", { path: "note.txt" }), "第一行\r\n第二行\n第三行");
	for (const path of ["../root-sibling/private.txt", privateFile, "outside.txt"]) {
		const message = await denied(tools, "read", { path }, "out_of_scope");
		assert.ok(!message.includes(root) && !message.includes("private marker"));
	}
	await denied(tools, "read", { path: "binary" }, "not_text");
	await denied(tools, "read_local_file", { path: "big" }, "too_large");
	await denied(tools, "read", { path: "note.txt", root: outside }, "invalid_arguments");
});

test("glob 列出授权根的普通文件或按模式筛选，分页时忽略隐藏项和链接", async (t) => {
	const { root, outside } = await fixture(t);
	const names = Array.from({ length: 103 }, (_, index) => `drafts/note-${String(index).padStart(3, "0")}.md`);
	await Promise.all(names.map((name) => writeFile(join(root, name), "")));
	await Promise.all([
		writeFile(join(root, ".ignored"), ""),
		writeFile(join(root, "root.txt"), ""),
		writeFile(join(root, "drafts", "other.txt"), ""),
		symlink(outside, join(root, "link"), "dir"),
	]);
	const tools = createLocalFileTools({ root });
	await denied(tools, "ls", {}, "unknown_tool");
	const all = { pattern: "**/*" };
	const first = await result(tools, "glob", all);
	assert.deepEqual(first, { files: names.slice(0, 100), next_cursor: names[99] });
	assert.deepEqual(await result(tools, "glob", { ...all, cursor: first.next_cursor }), {
		files: [...names.slice(100), "drafts/other.txt", "root.txt"],
		next_cursor: null,
	});
	const args = { path: "drafts", pattern: "**/*.md" };
	const glob = await result(tools, "glob", args);
	assert.deepEqual(glob, first);
	assert.deepEqual(await result(tools, "glob", { ...args, cursor: glob.next_cursor }), {
		files: names.slice(100),
		next_cursor: null,
	});
	await denied(tools, "glob", { ...all, path: "link" }, "out_of_scope");
});

test("grep 按行匹配并限制结果，越界文件及隐藏文件不参与搜索", async (t) => {
	const { root, outside } = await fixture(t);
	await Promise.all([
		writeFile(join(root, "result.txt"), "skip\r\none.+\r\none more\n"),
		writeFile(join(root, "drafts", "ignore.md"), "one more"),
		writeFile(join(root, ".hidden.txt"), "one more"),
		writeFile(join(outside, "outside.txt"), "one more"),
	]);
	await symlink(outside, join(root, "link"), "dir");
	const tools = createLocalFileTools({ root });
	assert.deepEqual(await result(tools, "grep", { pattern: "^one", include: "**/*.txt" }), {
		matches: [
			{ path: "result.txt", line: 2, text: "one.+" },
			{ path: "result.txt", line: 3, text: "one more" },
		],
		truncated: false,
	});
	assert.deepEqual(await result(tools, "grep", { pattern: ".+", path: "result.txt", literal: true }), {
		matches: [{ path: "result.txt", line: 2, text: "one.+" }],
		truncated: false,
	});
	await writeFile(join(root, "many.txt"), `${"a".repeat(700)}target\n${"target\n".repeat(101)}`);
	const many = await result(tools, "grep", { pattern: "target", path: "many.txt" });
	assert.equal(many.matches.length, 100);
	assert.ok(many.matches[0].text.includes("target"));
	assert.equal(many.truncated, true);
	await denied(tools, "grep", { pattern: "(" }, "invalid_arguments");
	await denied(tools, "grep", { pattern: "one", path: outside }, "out_of_scope");
});

test("grep 的正则 Worker 能被取消并会在执行超时后退出", { timeout: 10_000 }, async (t) => {
	const { root } = await fixture(t);
	await writeFile(join(root, "slow.txt"), `${"a".repeat(12_000)}!`);
	const tools = createLocalFileTools({ root });
	const args = { pattern: "^(a+)+\\1$", path: "slow.txt" };
	await denied(tools, "grep", args, "cancelled", AbortSignal.timeout(30));
	await denied(tools, "grep", args, "timeout");
});

test("write 和 edit 要求目录授权、文件版本和唯一匹配，失败保留原文件", async (t) => {
	const { root, writable, outside } = await fixture(t);
	const readonly = createLocalFileTools({ root });
	const tools = createLocalFileTools({ root, writableRoots: [writable] });
	assert.deepEqual(
		tools.definitions.slice(-2).map(({ name }) => name),
		["write", "edit"],
	);
	assert.throws(() => createLocalFileTools({ root, writableRoots: [outside] }), TypeError);
	const path = "drafts/note.txt";
	const filename = join(root, path);
	await denied(readonly, "write", { path, content: "denied" }, "permission_denied");
	await denied(tools, "write", { path: "note.txt", content: "denied" }, "permission_denied");
	const outsideFile = join(outside, "outside.txt");
	await writeFile(outsideFile, "private");
	await symlink(outsideFile, join(writable, "link.txt"));
	await symlink(outside, join(writable, "link-dir"), "dir");
	await denied(tools, "write", { path: "drafts/link.txt", content: "denied" }, "out_of_scope");
	await denied(tools, "write", { path: "drafts/link-dir/outside.txt", content: "denied" }, "out_of_scope");
	assert.equal(await readFile(outsideFile, "utf8"), "private");
	const created = await result(tools, "write", { path, content: "a a unique" });
	assert.equal((await result(tools, "read", { path })).revision, created.revision);
	await denied(tools, "write", { path, content: "overwrite" }, "conflict");
	await denied(tools, "edit", { path, oldString: "a", newString: "b", expectedRevision: created.revision }, "conflict");
	await denied(tools, "write", { path, content: "x".repeat(65_537), expectedRevision: created.revision }, "too_large");
	assert.equal(await readFile(filename, "utf8"), "a a unique");

	const peer = createLocalFileTools({ root, writableRoots: [writable] });
	const edited = await Promise.all([
		call(tools, "edit", { path, oldString: "unique", newString: "new", expectedRevision: created.revision }),
		call(peer, "write", { path, content: "concurrent change", expectedRevision: created.revision }),
	]);
	assert.equal(edited.filter(({ ok }) => ok).length, 1);
	assert.equal(edited.find(({ ok }) => !ok).error.code, "conflict");
	const current = await result(tools, "read", { path });
	assert.notEqual(current.revision, created.revision);
	assert.equal(current.content, await readFile(filename, "utf8"));
	await denied(
		tools,
		"edit",
		{ path, oldString: "never", newString: "x", expectedRevision: current.revision },
		"conflict",
	);
	assert.deepEqual((await readdir(writable)).sort(), ["link-dir", "link.txt", "note.txt"]);
});

test("工作区只读工具仅访问选中的目录或单文件，搜索结果路径可直接读取", async (t) => {
	const { root, writable, outside } = await fixture(t);
	await Promise.all([
		writeFile(join(writable, "selected.txt"), "hello"),
		writeFile(join(writable, "other.txt"), "other"),
		writeFile(join(root, "private.txt"), "private"),
		mkdir(join(outside, "drafts")),
	]);
	const tools = createLocalFileTools({ root });
	const selected = await bindLocalReadWorkspace(root, { kind: "file", path: "drafts/selected.txt" });
	const run = (workspace, name, args) => tools.execute({ name, arguments: args, workspace });
	for (const path of [".", "selected.txt", "drafts/selected.txt", join(writable, "selected.txt")]) {
		assert.equal((await run(selected, "read", { path })).data?.content, "hello");
	}
	for (const name of ["glob", "grep"]) {
		const data = (await run(selected, name, { pattern: name === "glob" ? "**/*" : "hello" })).data;
		const files = data.files ?? data.matches.map(({ path }) => path);
		assert.deepEqual(files, ["selected.txt"]);
		assert.equal((await run(selected, "read", { path: files[0] })).data.content, "hello");
		assert.equal((await run(selected, name, { pattern: "other", path: "other.txt" })).error.code, "out_of_scope");
	}
	const directory = await bindLocalReadWorkspace(root, { kind: "directory", path: "drafts" });
	assert.deepEqual((await run(directory, "glob", { pattern: "**/*" })).data.files, ["other.txt", "selected.txt"]);
	assert.equal((await run(directory, "read", { path: join(root, "private.txt") })).error.code, "out_of_scope");
	await rename(join(writable, "selected.txt"), join(writable, "moved.txt"));
	await symlink(join(writable, "other.txt"), join(writable, "selected.txt"));
	assert.equal((await run(selected, "read", { path: "." })).error.code, "out_of_scope");
	const changedGrant = createLocalFileTools({ root: outside });
	assert.equal(
		(await changedGrant.execute({ name: "glob", arguments: { pattern: "**/*" }, workspace: directory })).error.code,
		"out_of_scope",
	);
	await rename(writable, join(root, "original"));
	await symlink(outside, writable, "dir");
	assert.equal((await run(directory, "glob", { pattern: "**/*" })).error.code, "out_of_scope");
});
