import { randomUUID } from "node:crypto";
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
	await mkdir(workspace);
	host = await createLocalTools({ workspace, stateDir });
});
afterEach(async () => {
	await host.close();
	await rm(temp, { recursive: true, force: true });
});

async function bind(ids: string[], automatic = false, sessionId = "s") {
	return (await host.request({ op: "bind", sessionId, ids, automatic })) as {
		tools: FunctionDefinition[];
		confirm: string[];
	};
}

it("Computer Use 保留任务级确认，并且只授权此次调用", async () => {
	await host.close();
	const execute = vi.fn(async () => ({ output: "ok", is_error: false }));
	host = await createLocalTools({ workspace, stateDir, computerUse: { parameters: {}, run: execute } });
	await host.request({ op: "list" });
	const { tools, confirm } = await bind(["computer-use"], true);
	expect(tools.map(({ name }) => name)).toEqual(["kit_local_computer_use"]);
	expect(confirm).toEqual(["kit_local_computer_use"]);
	const args = { text: "在所选屏幕读取天气并发送一条消息" };
	expect((await call("kit_local_computer_use", args)).is_error).toBe(true);
	expect(execute).not.toHaveBeenCalled();
	expect((await call("kit_local_computer_use", args, true, "approved")).is_error).toBe(false);
	expect((await call("kit_local_computer_use", args, true, "approved")).is_error).toBe(false);
	expect((await call("kit_local_computer_use", args)).is_error).toBe(true);
	expect(execute).toHaveBeenCalledOnce();
});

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

it("刷新目录或绑定失败会撤销此前的全自动授权", async () => {
	const path = "result.txt";
	const args = { path, content: "authorized" };
	await host.request({ op: "list" });
	await bind(["write"], true);
	expect((await call("kit_local_write", args)).is_error).toBe(false);

	await host.request({ op: "list" });
	const changed = { path, content: "unauthorized" };
	expect(await call("kit_local_write", changed, true)).toMatchObject({
		is_error: true,
		output: "该会话未授权此工具。",
	});

	await bind(["write"], true);
	await expect(bind(["write", "removed-tool"], true)).rejects.toThrow("本机工具已变化");
	expect(await call("kit_local_write", changed, true)).toMatchObject({
		is_error: true,
		output: "该会话未授权此工具。",
	});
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
	for (const source of Object.keys(origins)) {
		const group = all.tools.filter((tool) => tool.description.includes(`demo（${source}）`));
		expect(group).toHaveLength(2);
		const read = group.find((tool) => tool.name.startsWith("kit_local_skill_read_"));
		const run = group.find((tool) => tool.name.startsWith("kit_local_skill_run_"));
		expect(all.confirm).toContain(run?.name);
		expect((await call(read?.name ?? "", {})).output).toContain(`PRIVATE_BODY ${source}`);
	}
	const { tools, confirm } = await bind(["skill:手动:manual"]);
	expect(tools[0]?.description).toBe("demo（手动）：Small tool。先读取 SKILL.md，再按需读取相对路径引用。");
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
});
