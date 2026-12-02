import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLocalFileTools } from "@openagentkit/collaboration-sdk/node";

test("新建、编辑与覆盖的差异来自已校验的实际文件，冲突给出可执行的原因", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "kit-file-change-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const tools = createLocalFileTools({ root, writableRoots: [root] });
	const path = "note.txt";
	const call = (name, args) => tools.execute({ name, arguments: { path, ...args } });
	const content = "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nb\nl\n";
	const created = await call("write", { content });
	assert.equal(created.data.operation, "create");
	assert.equal(created.data.diff.added, 12);
	const expectedRevision = created.data.revision;
	for (const [name, args, reason] of [
		["write", { content: "" }, "revision_required"],
		["edit", { expectedRevision, oldString: "absent", newString: "!" }, "match_not_found"],
		["edit", { expectedRevision, oldString: "b", newString: "!" }, "match_not_unique"],
		["write", { expectedRevision: "0".repeat(64), content: "" }, "stale_revision"],
	]) {
		const result = await call(name, args);
		assert.equal(result.error.code, "conflict");
		assert.equal(result.error.reason, reason);
		assert.ok(!result.error.message.includes(root));
		assert.equal(await readFile(join(root, path), "utf8"), content);
	}
	const overwrite = content.replaceAll("b", "B");
	const result = await call("write", { expectedRevision, content: overwrite });
	assert.deepEqual(result.data.diff, {
		patch: "@@ -1,5 +1,5 @@\n a\n-b\n+B\n c\n d\n e\n@@ -8,5 +8,5 @@\n h\n i\n j\n-b\n+B\n l",
		added: 2,
		removed: 2,
		truncated: false,
	});
	const edited = await call("edit", { expectedRevision: result.data.revision, oldString: "d\ne\n", newString: "!" });
	assert.equal(edited.data.operation, "update");
	assert.match(edited.data.diff.patch, /-d\n-e\n-f\n\+!f/);
	const final = await readFile(join(root, path), "utf8");
	const noop = await call("write", { expectedRevision: edited.data.revision, content: final });
	assert.deepEqual(noop.data.diff, { patch: "", added: 0, removed: 0, truncated: false });
});

test("截断片段仍报告全部增删，UTF-8 超长行和末尾换行能回放", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "kit-file-preview-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const tools = createLocalFileTools({ root, writableRoots: [root] });
	const write = (content, expectedRevision) =>
		tools.execute({ name: "write", arguments: { path: "note", content, expectedRevision } });
	const many = await write("文\n".repeat(500));
	assert.equal(many.data.diff.patch.split("\n").length, 200);
	assert.equal(many.data.diff.truncated, true);
	assert.equal(many.data.diff.added, 500);
	const long = await write("🙂".repeat(16000), many.data.revision);
	assert.equal(long.data.diff.added, 1);
	assert.equal(long.data.diff.removed, 500);
	const other = await tools.execute({ name: "write", arguments: { path: "utf8", content: "🙂".repeat(16000) } });
	assert.equal(other.data.diff.truncated, true);
	assert.ok(Buffer.byteLength(other.data.diff.patch) <= 16384);
	assert.ok(!other.data.diff.patch.includes("�"));
	const newline = await write("one\n", long.data.revision);
	const noNewline = await write("one", newline.data.revision);
	assert.match(noNewline.data.diff.patch, /-one\n\+one\n\\ No newline at end of file$/);
});
