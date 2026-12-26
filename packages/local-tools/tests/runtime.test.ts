import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocalTools, type LocalTools } from "../src/index.js";
import type { FunctionDefinition, Result } from "../src/tools.js";

let temp: string;
let workspace: string;
let stateDir: string;
let host: LocalTools;
let bindingId: string;
const home = vi.hoisted(() => ({ path: "" }));
vi.mock("node:os", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:os")>()),
	homedir: () => home.path,
}));

beforeEach(async () => {
	temp = await realpath(await mkdtemp(join(tmpdir(), "kit-local-")));
	home.path = join(temp, "home");
	workspace = join(temp, "work");
	stateDir = join(temp, "receipts");
	bindingId = "";
	await mkdir(workspace);
	host = await createLocalTools({ workspace, stateDir });
});
afterEach(async () => {
	await host.close();
	await rm(temp, { recursive: true, force: true });
});

async function bind(ids: string[], automatic = false, sessionId = "s") {
	const result = (await host.request({ op: "bind", sessionId, ids, automatic })) as {
		bindingId: string;
		tools: FunctionDefinition[];
		confirm: string[];
	};
	bindingId = result.bindingId;
	return result;
}

function call(
	name: string,
	args: Record<string, unknown>,
	approved = false,
	key: string = randomUUID(),
	sessionId = "s",
) {
	return host.request({
		op: "execute",
		sessionId,
		bindingId,
		approved,
		call: {
			name,
			arguments: args,
			call_id: key,
			session_thread_id: "thread",
			request_event_id: "event",
		},
	}) as Promise<Result>;
}

function scoped(
	turnEventId: string,
	writeTarget: { location: string; path?: string; source?: string } | undefined,
	path = "notes.txt",
	approved = false,
	name = "kit_local_write",
) {
	const id = randomUUID();
	const args = name === "kit_local_read" ? { path } : { path, content: "scoped" };
	return {
		op: "execute",
		sessionId: "s",
		bindingId,
		turnEventId,
		writeTarget,
		approved,
		call: { name, arguments: args, call_id: id, request_event_id: id },
	};
}

it.each([undefined, "thrd_main"])("主线程缺省和显式别名共用执行占位，保留动态线程区分（起始 %s）", async (thread) => {
	await host.request({ op: "list" });
	await bind(["write"]);
	const input = scoped("t", undefined, "log.txt", true);
	const execute = (session_thread_id?: string) =>
		host.request({ ...input, bindingId, call: { ...input.call, session_thread_id } });
	await expect(execute(thread)).resolves.toMatchObject({ is_error: false });
	const file = join(workspace, "log.txt");
	await writeFile(file, "later");
	await expect(execute(thread ? undefined : "thrd_main")).resolves.toMatchObject({ is_error: false });
	expect(await readFile(file, "utf8")).toBe("later");
	await bind(["write"]);
	await expect(execute(thread ? undefined : "thrd_main")).resolves.toMatchObject({ is_error: true });
	expect(await readFile(file, "utf8")).toBe("later");
	await expect(execute("thrd_other")).resolves.toMatchObject({ is_error: false });
	expect(await readFile(file, "utf8")).toBe("scoped");
});

it.each([undefined, "thrd_main"])("重启后兼容旧账本中的主线程键 %s", async (thread) => {
	await host.request({ op: "list" });
	await bind(["write"]);
	const input = scoped("t", undefined, "never.txt", true);
	const key = createHash("sha256")
		.update(JSON.stringify(["local", "s", thread, input.call.request_event_id, input.call.call_id]))
		.digest("hex");
	await mkdir(stateDir, { recursive: true });
	await writeFile(join(stateDir, `${key}.json`), JSON.stringify({ state: "executing" }), { mode: 0o600 });
	await expect(
		host.request({ ...input, call: { ...input.call, session_thread_id: thread ? undefined : "thrd_main" } }),
	).resolves.toMatchObject({ is_error: true });
	expect(await readdir(workspace)).not.toContain("never.txt");
});

it("同轮新 ID 和其他线程都不能重复替换文件，原调用仍复用回执，外部修改不被覆盖", async () => {
	await host.request({ op: "list" });
	await bind(["write"], true);
	const target = { location: "local", path: "notes.txt" };
	const first = scoped("turn", target);
	const same = scoped("turn", target);
	const request = host.request(first);
	await expect(host.request(same)).rejects.toThrow("本机操作进行中");
	await expect(request).resolves.toMatchObject({ is_error: false, output: "文件已保存。" });
	const path = join(workspace, target.path);
	await writeFile(path, "外部修改");
	await expect(host.request({ ...same, call: { ...same.call, session_thread_id: "other" } })).resolves.toMatchObject({
		is_error: false,
		output: expect.stringContaining("本次重复请求未执行"),
	});
	await expect(host.request(first)).resolves.toMatchObject({ is_error: false, output: "文件已保存。" });
	expect(await readFile(path, "utf8")).toBe("外部修改");
	const next = scoped("next", target);
	await expect(host.request(next)).resolves.toMatchObject({ is_error: false, output: "文件已保存。" });
	expect(await readFile(path, "utf8")).toBe("scoped");
});

it("原调用账本已有记录但失去内存回执，不能换 ID 接着写", async () => {
	await host.request({ op: "list" });
	await bind(["write"], true);
	const target = { location: "local", path: "notes.txt" };
	const first = scoped("turn", target);
	await expect(host.request(first)).resolves.toMatchObject({ is_error: false });
	await writeFile(join(workspace, target.path), "外部修改");
	await bind(["write"], true);
	await expect(host.request({ ...first, bindingId })).resolves.toMatchObject({ is_error: true });
	await expect(host.request(scoped("turn", target))).resolves.toMatchObject({ is_error: true });
	expect(await readFile(join(workspace, target.path), "utf8")).toBe("外部修改");
});

it("二次修改要重新确认，编辑会使上次保存摘要失效，失败后不能换 ID 重试", async () => {
	await host.request({ op: "list" });
	await bind(["write", "edit"], true);
	const target = { location: "local", path: "notes.txt" };
	const first = scoped("turn", target);
	await expect(host.request(first)).resolves.toMatchObject({ is_error: false });
	const edit = scoped("turn", target, target.path, false, "kit_local_edit");
	const update = {
		...edit,
		call: { ...edit.call, arguments: { path: target.path, old_text: "scoped", new_text: "changed" } },
	};
	await expect(host.request(update)).resolves.toMatchObject({ is_error: true });
	await expect(host.request({ ...update, approved: true })).resolves.toMatchObject({ is_error: false });
	const restore = scoped("turn", target, target.path, true);
	await expect(host.request(restore)).resolves.toMatchObject({ is_error: false, output: "文件已保存。" });
	expect(await readFile(join(workspace, target.path), "utf8")).toBe("scoped");
	const bad = scoped("turn", target, target.path, true, "kit_local_edit");
	await expect(host.request(bad)).resolves.toMatchObject({ is_error: true });
	await expect(host.request(scoped("turn", target, target.path, true))).resolves.toMatchObject({ is_error: true });
});

it("保护轮内仅预先指定的同一个文件可自动写入，变更或移除限制不能绕过锁定", async () => {
	await host.request({ op: "list" });
	await bind(["read", "write", "edit", "shell"], true);
	const local = { location: "local", path: "notes.txt" };
	const first = scoped("turn", local);
	await expect(host.request(first)).resolves.toMatchObject({ is_error: false });
	await expect(host.request(first)).resolves.toMatchObject({ is_error: false });
	await expect(host.request(scoped("turn", local, "other.txt", true))).resolves.toMatchObject({ is_error: true });
	await expect(
		host.request(scoped("turn", { location: "local", path: "other.txt" }, "other.txt", true)),
	).resolves.toMatchObject({ is_error: true });
	await expect(host.request(scoped("turn", undefined, "other.txt", true))).resolves.toMatchObject({ is_error: true });
	await expect(call("kit_local_write", { path: "other.txt", content: "x" }, true)).resolves.toMatchObject({
		is_error: true,
	});
	await expect(host.request(scoped("turn", local, "notes.txt", false, "kit_local_read"))).resolves.toMatchObject({
		is_error: false,
	});
	expect(await readdir(workspace)).toEqual(["notes.txt"]);
	const next = scoped("next-turn", undefined, "other.txt");
	await expect(host.request(next)).resolves.toMatchObject({ is_error: false });
	expect(await readFile(join(workspace, "other.txt"), "utf8")).toBe("scoped");
});

it.each([{ location: "confirm" }, { location: "local" }, { location: "local", path: "notes.txt", source: "inferred" }])(
	"仅推断出文件或未指定路径时全自动仍要求逐次确认，同轮其他线程也不能换文件 (%j)",
	async (target) => {
		await host.request({ op: "list" });
		await bind(["write", "edit"], true);
		const request = scoped("one", target);
		await expect(host.request(request)).resolves.toMatchObject({ is_error: true });
		expect(await readdir(workspace)).toEqual([]);
		await expect(host.request({ ...request, approved: true })).resolves.toMatchObject({ is_error: false });
		const edit = scoped("one", target, "notes.txt", false, "kit_local_edit");
		const update = {
			...edit,
			call: { ...edit.call, arguments: { path: "notes.txt", old_text: "scoped", new_text: "updated" } },
		};
		await expect(host.request(update)).resolves.toMatchObject({ is_error: true });
		await expect(host.request({ ...update, approved: true })).resolves.toMatchObject({ is_error: false });
		expect(await readFile(join(workspace, "notes.txt"), "utf8")).toBe("updated");
		const alternative = scoped("one", target, "else.txt", true);
		await expect(
			host.request({ ...alternative, call: { ...alternative.call, session_thread_id: "other" } }),
		).resolves.toMatchObject({ is_error: true });
		expect(await readdir(workspace)).toEqual(["notes.txt"]);
	},
);

it("推断位置不明确时批准无效，移除来源或路径、换文件后不得恢复原轮写入", async () => {
	await host.request({ op: "list" });
	await expect(bind(["write", "read"], true)).resolves.toMatchObject({ inferredWriteProtection: true });
	const target = { location: "local", source: "inferred", path: "notes.txt" };
	const uncertain = scoped("uncertain", { location: "confirm", source: "inferred" }, target.path, true);
	await expect(host.request(uncertain)).resolves.toMatchObject({ is_error: true });
	for (const [id, changed] of [
		["missing-source", { location: "local", path: target.path }],
		["missing-path", { location: "local", source: "inferred" }],
		["missing-target", undefined],
		["wrong-file", target],
	] as const) {
		const request = scoped(id, target);
		await expect(host.request(request)).resolves.toMatchObject({ is_error: true });
		const path = id === "wrong-file" ? "another.txt" : target.path;
		await expect(host.request(scoped(id, changed, path, true))).resolves.toMatchObject({ is_error: true });
		await expect(host.request({ ...request, approved: true })).resolves.toMatchObject({ is_error: true });
	}
	expect(await readdir(workspace)).toEqual([]);
	expect(await readdir(temp)).not.toContain("receipts");
});

it("保护轮禁止终端，云端和只读目标拒绝本机写入，均在账本前拒绝", async () => {
	await host.request({ op: "list" });
	await bind(["write", "shell"], true);
	for (const location of ["none", "cloud", "local", "confirm"]) {
		const request = scoped(location, { location }, "notes.txt", true);
		if (location === "none" || location === "cloud")
			await expect(host.request(request)).resolves.toMatchObject({ is_error: true });
		await expect(
			host.request({
				...request,
				call: { ...request.call, name: "kit_local_shell", arguments: { command: "echo blocked" } },
			}),
		).resolves.toMatchObject({ is_error: true });
	}
	expect(await readdir(workspace)).toEqual([]);
	expect(await readdir(temp)).not.toContain("receipts");
});

it("宿主拒绝不规范目标、越界路径、缺失轮次和未确认的手动写入", async () => {
	await host.request({ op: "list" });
	await bind(["write"]);
	const fixed = scoped("turn", { location: "local", path: "notes.txt" });
	await expect(host.request(fixed)).resolves.toMatchObject({ is_error: true });
	await expect(host.request({ ...fixed, approved: true, turnEventId: undefined })).resolves.toMatchObject({
		is_error: true,
	});
	for (const path of ["../bad", "/tmp/bad", "a//b", "a/./b", "a\\b", "root:bad", " bad", "bad\nfile"]) {
		await expect(host.request(scoped("turn", { location: "local", path }, path, true))).rejects.toThrow();
		await expect(host.request(scoped(randomUUID(), { location: "confirm" }, path, true))).resolves.toMatchObject({
			is_error: true,
		});
	}
	expect(await readdir(workspace)).toEqual([]);
	expect(await readdir(temp)).not.toContain("receipts");
});

it("文件工具限制工作区、敏感路径、系统链接和输出大小，grep 按字面匹配", async () => {
	await writeFile(join(temp, "outside.txt"), "PRIVATE");
	await writeFile(join(workspace, ".env.local"), "PRIVATE");
	await writeFile(join(workspace, "note.txt"), `A[.*]\npassword=PRIVATE\n${"a".repeat(50000)}`);
	await symlink(temp, join(workspace, "escape"), process.platform === "win32" ? "junction" : "dir");
	const list = await host.request({ op: "list" });
	expect(JSON.stringify(list)).not.toContain(temp);
	const { confirm } = await bind(["read", "list", "grep", "glob"]);
	expect(confirm).toEqual([]);
	const result = await call("kit_local_read", { path: "note.txt" });
	expect(result.is_error).toBe(false);
	expect(result.output).not.toContain("PRIVATE");
	expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(24576);
	expect((await call("kit_local_list", {})).output).toBe("note.txt");
	expect((await call("kit_local_glob", { pattern: "**/*.txt" })).output).toBe("note.txt");
	expect((await call("kit_local_grep", { query: "[.*]" })).output).toBe("note.txt:1: A[.*]");
	for (const path of [
		"../outside.txt",
		"escape/outside.txt",
		".env.local",
		join(temp, "outside.txt"),
		".git/config",
		"C:\\other.txt",
	]) {
		expect((await call("kit_local_read", { path })).is_error).toBe(true);
	}
	expect((await call("kit_local_shell", { command: "echo abc" }, true)).is_error).toBe(true);
	await expect(host.request({ op: "list", mcpConfig: "unauthorized" })).rejects.toThrow("请求无效");
});

it("逐次确认、全自动切换、唯一替换及重启后的持久去重", async () => {
	const interpreter = process.platform === "win32" ? "PowerShell" : "/bin/sh";
	expect(await host.request({ op: "list" })).toMatchObject({
		issues: [],
		diagnostics: [],
		tools: expect.arrayContaining([expect.objectContaining({ id: "shell", interpreter })]),
	});
	const { tools } = await bind(["write", "edit", "shell"]);
	const shell = tools.find((tool) => tool.name === "kit_local_shell");
	expect(shell?.description).toBe(`在本机工作区执行命令，可访问工作区外内容，使用 ${interpreter}。`);
	expect(shell).not.toHaveProperty("interpreter");
	const path = "result.txt";
	const args = { path, content: "first" };
	expect((await call("kit_local_write", args, false, "write")).is_error).toBe(true);
	await expect(readFile(join(workspace, path))).rejects.toThrow();
	expect((await call("kit_local_write", args, true, "write")).is_error).toBe(false);
	const update = { path, old_text: "first", new_text: "second second" };
	expect((await call("kit_local_edit", update, true)).is_error).toBe(false);
	expect((await call("kit_local_edit", { path, old_text: "second", new_text: "third" }, true)).is_error).toBe(true);
	expect((await call("kit_local_write", args, true, "write")).is_error).toBe(false);
	expect((await call("kit_local_write", { path, content: "changed" }, true, "write")).is_error).toBe(true);
	expect(await readFile(join(workspace, path), "utf8")).toBe("second second");
	expect((await bind(["shell"], true)).confirm).toEqual(["kit_local_shell"]);
	expect((await call("kit_local_shell", { command: "echo automatic" })).output).toContain("automatic");
	await bind(["shell"], false, "s2");
	expect((await call("kit_local_shell", { command: "echo denied" }, true)).is_error).toBe(true);
	expect((await call("kit_local_shell", { command: "echo denied" }, false, "new", "s2")).is_error).toBe(true);
	await host.close();
	host = await createLocalTools({ workspace, stateDir });
	await host.request({ op: "list" });
	await bind(["write"]);
	expect((await call("kit_local_write", args, true, "write")).output).toContain("禁止重复执行");
	const receipts = await Promise.all((await readdir(stateDir)).map((file) => readFile(join(stateDir, file), "utf8")));
	expect(receipts.join("")).not.toMatch(/result\.txt|first|second|automatic/);
	expect(await readFile(join(workspace, path), "utf8")).toBe("second second");
});

it("同一会话按原权限重新绑定，迟到的执行请求不会借用新授权，已执行的写入不能重跑", async () => {
	await host.request({ op: "list" });
	const original = await bind(["write"], true);
	const pending = {
		op: "execute",
		sessionId: "s",
		approved: true,
		call: {
			name: "kit_local_write",
			arguments: { path: "report.md", content: "一次写入" },
			call_id: "write",
			request_event_id: "event",
		},
	};
	const delayed = { ...pending, bindingId: original.bindingId };
	const next = await bind(["write"], true);
	expect(next.bindingId).not.toBe(original.bindingId);
	await expect(host.request(pending)).rejects.toThrow("请升级 Kit 网页或桌面端并重新授权");
	await expect(host.request(delayed)).rejects.toThrow("绑定已失效");
	expect(await readdir(workspace)).toEqual([]);
	expect(await readdir(temp)).not.toContain("receipts");

	const request = { ...pending, bindingId: next.bindingId };
	expect(await host.request(request)).toMatchObject({ is_error: false });
	const path = join(workspace, "report.md");
	expect(await readFile(path, "utf8")).toBe("一次写入");
	await writeFile(path, "已更新");
	const rebound = await bind(["write"], true);
	await expect(host.request(request)).rejects.toThrow("绑定已失效");
	expect(await host.request({ ...pending, bindingId: rebound.bindingId })).toMatchObject({
		is_error: true,
		output: expect.stringContaining("禁止重复执行"),
	});
	expect(await readFile(path, "utf8")).toBe("已更新");
	const files = await readdir(stateDir);
	expect(files).toHaveLength(1);
	expect(await readFile(join(stateDir, files[0]!), "utf8")).not.toContain(next.bindingId);
});

it("刷新目录或绑定失败会撤销此前的全自动授权", async () => {
	const path = "result.txt";
	const args = { path, content: "authorized" };
	await host.request({ op: "list" });
	await bind(["write"], true);
	expect((await call("kit_local_write", args)).is_error).toBe(false);

	await host.request({ op: "list" });
	const changed = { path, content: "unauthorized" };
	await expect(call("kit_local_write", changed, true)).rejects.toThrow("绑定已失效");

	await bind(["write"], true);
	await expect(bind(["write", "removed-tool"], true)).rejects.toThrow("本机工具已变化");
	await expect(call("kit_local_write", changed, true)).rejects.toThrow("绑定已失效");
	expect(await readFile(join(workspace, path), "utf8")).toBe("authorized");
});

it("取消执行中的命令，断连后禁止沿用权限，状态未知时不重新执行", async () => {
	await host.request({ op: "list" });
	await bind(["shell"], true);
	const args = { command: `node -e "require('node:fs').writeFileSync('started', 'ok');setTimeout(()=>{},30000)"` };
	const pending = call("kit_local_shell", args, false, "cancel");
	// 去重占位早于命令启动，等到真实子进程就绪再取消。
	await vi.waitFor(async () => expect(await readFile(join(workspace, "started"), "utf8")).toBe("ok"), {
		timeout: 3000,
	});
	await host.request({ op: "cancel" });
	expect((await pending).is_error).toBe(true);
	expect((await call("kit_local_shell", args, false, "cancel")).output).toContain("结果未知");
	await host.request({ op: "disconnect" });
	await expect(host.request({ op: "list" })).rejects.toThrow("关闭");
});

it("同名用户和项目 Skill 独立授权，按需读说明、相对引用，脚本另行确认", async () => {
	const manual = join(temp, "manual");
	const origins = {
		"用户.agents": join(home.path, ".agents", "skills", "demo"),
		"项目.agents": join(workspace, ".agents", "skills", "demo"),
		"项目.claude": join(workspace, ".claude", "skills", "demo"),
		"项目.codex": join(workspace, ".codex", "skills", "demo"),
		手动: manual,
	};
	for (const [source, dir] of Object.entries(origins)) {
		await mkdir(join(dir, "scripts"), { recursive: true });
		await writeFile(join(dir, "SKILL.md"), `---\nname: demo\ndescription: Small tool\n---\nPRIVATE_BODY ${source}`);
	}
	await writeFile(join(manual, "reference.md"), "Reference");
	await writeFile(join(manual, "scripts", "echo.mjs"), "process.stdout.write(process.argv[2]);");
	await host.close();
	host = await createLocalTools({ workspace, stateDir, skillsDir: manual });
	const catalog = (await host.request({ op: "list" })) as { tools: { id: string; kind: string }[] };
	const skills = catalog.tools.filter((t) => t.kind === "skill");
	const meta = { title: "demo", summary: "Small tool" };
	expect(skills).toMatchObject([
		{ ...meta, id: "skill:用户.agents:demo", source: "user", directory: ".agents" },
		{ ...meta, id: "skill:项目.agents:demo", source: "project", directory: ".agents" },
		{ ...meta, id: "skill:项目.codex:demo", source: "project", directory: ".codex" },
		{ ...meta, id: "skill:项目.claude:demo", source: "project", directory: ".claude" },
		{ ...meta, id: "skill:手动:manual", source: "manual" },
	]);
	expect(skills.at(-1)).not.toHaveProperty("directory");
	const all = await bind(skills.map((skill) => skill.id));
	expect(JSON.stringify([catalog, all])).not.toContain("PRIVATE_BODY");
	expect(JSON.stringify(all)).not.toContain(temp);
	expect(new Set(all.tools.map(({ name }) => name)).size).toBe(2 * skills.length);
	for (const source of Object.keys(origins)) {
		const group = all.tools.filter((tool) => tool.description.includes(`demo（${source}）`));
		expect(group).toHaveLength(2);
		const read = group.find((tool) => tool.name.startsWith("kit_local_skill_read_"));
		const run = group.find((tool) => tool.name.startsWith("kit_local_skill_run_"));
		expect(read?.name).toMatch(/^kit_local_skill_read_[0-9a-f]{12}$/);
		expect(run?.name).toBe(read?.name.replace("_read_", "_run_"));
		expect(all.confirm).toContain(run?.name);
		expect((await call(read?.name ?? "", {})).output).toContain(`PRIVATE_BODY ${source}`);
	}
	await host.request({ op: "list" });
	const { tools, confirm } = await bind(["skill:手动:manual"]);
	expect(tools).toEqual(all.tools.filter((tool) => tool.description.includes("demo（手动）")));
	expect(tools[0]?.description).toContain("本机 Skill demo（手动）。Small tool");
	expect(tools[0]?.description).toContain("{} 读取 SKILL.md");
	expect((await call(all.tools[0]!.name, {})).is_error).toBe(true);
	const read = tools[0]?.name ?? "";
	const run = tools[1]?.name ?? "";
	expect(confirm).toEqual([run]);
	expect((await call(read, {})).output).toContain("PRIVATE_BODY");
	expect((await call(read, { path: "reference.md" })).output).toBe("Reference");
	expect((await call(read, { path: "../private" })).is_error).toBe(true);
	const args = { path: "scripts/echo.mjs", args: ["script-ok"] };
	expect((await call(run, args)).is_error).toBe(true);
	expect((await call(run, args, true)).output).toContain("script-ok");
});

it("发现问题和旧诊断逐项对应，Skill 展示字段清洗敏感内容并排除内置说明", async () => {
	const root = join(workspace, ".codex", "skills");
	for (const name of ["broken", "plain", "sensitive"]) await mkdir(join(root, name), { recursive: true });
	await writeFile(join(root, "plain", "SKILL.md"), "Body");
	await writeFile(
		join(root, "sensitive", "SKILL.md"),
		"---\nname: token=PRIVATE\ndescription: password=PRIVATE\n---\nBody",
	);
	const mcpConfig = join(temp, "bad.json");
	await writeFile(mcpConfig, "{");
	await host.close();
	host = await createLocalTools({ workspace, stateDir, mcpConfig, skillsDir: join(temp, "absent") });
	const list = await host.request({ op: "list" });
	expect(list).toMatchObject({
		issues: [{ code: "mcpConfig" }, { code: "skillUnreadable", name: "broken" }, { code: "skillDirectory" }],
		diagnostics: [
			"无法导入 MCP 配置，请检查 JSON 或 TOML 文件。",
			"项目.codex 中的 broken 无法读取 SKILL.md。",
			"手动指定的 Skill 目录不可用。",
		],
		tools: expect.arrayContaining([
			expect.objectContaining({ title: "plain", summary: "", description: "读取本地 Skill 使用说明及相对引用。" }),
			expect.objectContaining({ title: "token=[已隐藏]", summary: "password=[已隐藏]" }),
		]),
	});
	expect(JSON.stringify(list)).not.toContain(temp);
	expect(JSON.stringify(list)).not.toContain("PRIVATE");
	const { tools } = await bind(["skill:项目.codex:sensitive"]);
	expect(JSON.stringify(tools)).not.toContain("PRIVATE");
	expect(tools[0]?.description).toContain("password=[已隐藏]");
});
