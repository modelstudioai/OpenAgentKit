#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { completedOwners, driver, inspect, sqliteFile } from "./auth-inspect.mjs";
import { ownership } from "./auth-ownership.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const [action, arg, flag, ...rest] = process.argv.slice(2);
const env = process.env;
const stage = (batch) => join(root, batch, "runtime");
const bin = (batch) => join(stage(batch), "server/dist/bin.js");
async function prepare() {
	const sums = await readFile(join(root, "SHA256SUMS"), "utf8");
	for (const line of sums.trim().split("\n")) {
		const hash = createHash("sha256");
		for await (const chunk of createReadStream(join(root, line.slice(66)))) hash.update(chunk);
		assert(hash.digest("hex") === line.slice(0, 64), "介质校验失败");
	}
	for (const batch of ["A", "B", "C"]) {
		const dir = stage(batch);
		if (existsSync(join(dir, ".ready"))) {
			assert((await readFile(join(dir, ".ready"), "utf8")) === sums, "运行目录与交付介质不匹配");
			continue;
		}
		await mkdir(dir);
		execFileSync("tar", ["-xzf", join(root, batch, "kit-release.tgz"), "-C", dir]);
		await copyFile(join(root, batch, "offline.mjs"), join(dir, "server/dist/offline.mjs"));
		await writeFile(join(dir, ".ready"), sums, { flag: "wx" });
	}
}

function run(batch, args = []) {
	const file = join(stage(batch), "server/dist/offline.mjs");
	const child = spawnSync(process.execPath, [file, ...args], {
		env: { ...env, KIT_ENV_FILE: "off" },
		stdio: ["pipe", "ignore", "pipe"],
	});
	assert(child.status === 0, batch + " 阶段失败，请核对配置和迁移记录，停止放量");
}
async function snapshot(before) {
	if (!before.version) return;
	if (driver !== "sqlite") {
		assert(env.KIT_RESTORE_URL && env.KIT_RESTORE_URL !== env.KIT_DATABASE_URL, "请提供独立恢复库");
		assert.deepEqual(await inspect(env.KIT_RESTORE_URL), before, "恢复库统计不一致");
		return;
	}
	assert(isAbsolute(env.KIT_BACKUP_DIR ?? ""), "需要受保护的 KIT_BACKUP_DIR");
	const dir = await mkdtemp(join(env.KIT_BACKUP_DIR, "kit-" + before.version + "-"));
	const db = new DatabaseSync(sqliteFile, { readOnly: true });
	const file = join(dir, "kit.sqlite");
	try {
		await backup(db, file);
	} finally {
		db.close();
	}
	const restored = join(dir, "restore.sqlite");
	await copyFile(file, restored);
	assert.deepEqual(await inspect(restored), before, "备份恢复校验失败");
	console.log("已验证备份", dir);
}
function post(state) {
	assert(!state.orphans && !state.unmapped && !state.mismatch, "存在绑定或管理主体缺口，停止放量");
	console.log(JSON.stringify(state));
}
async function advance(before, batch, input) {
	run(batch, [], input);
	const after = await inspect();
	assert.equal(after.version, { A: 47, B: 48, C: 49 }[batch]);
	if (before.version) assert.deepEqual(after.counts, before.counts, "业务记录数变化，请停止并核对");
	if (batch === "A") assert(["standard", "legacy_dual"].includes(after.policy));
	else post(after);
	return after;
}
async function compatibility(state) {
	if (state.version === 49) {
		post(state);
		return;
	}
	if (state.version === 48) {
		run("B");
		post(await inspect());
		return;
	}
	run("B", ["validate"]);
	if (state.version === 46 || state.version === 47) {
		assert(arg === "--original-config", "046/047 须用原配置并确认 --original-config");
		state = await advance(state, "A");
	}
	await advance(state, "B");
	console.log("部署 B/runtime 并完成账号与客户端迁移，未执行清理");
}
async function cleanup(state) {
	if (state.version === 49) {
		post(state);
		return;
	}
	assert(state.version === 48 && flag === "--approve=048-to-049", "保留兼容版，需要 048 和显式清理批准");
	post(state);
	assert(!state.dependencies, "存在引用旧字段的二开对象，保留兼容版");
	assert(
		!env.ADMIN_TOKEN?.trim() && !env.KIT_ADMIN_TOKENS?.trim() && state.admins && !state.activeBearer,
		"请确认管理员和旧令牌退场",
	);
	assert(arg, "缺少依赖及批准记录");
	const record = JSON.parse(await readFile(arg, "utf8"));
	assert(record.from === 48 && record.to === 49 && record.offline === env.KIT_MAINTENANCE_ID, "维护窗口或版本不匹配");
	run("B");
	const check = await inspect();
	assert.deepEqual(check, state);
	assert.deepEqual(record.pending, state.pending, "须逐项核实未迁移主体清单");
	for (const item of [
		"backup",
		"restore",
		"admins",
		"scripts",
		"clients",
		"groups",
		"offline",
		"dependencies",
		"ownership",
		"approval",
	]) {
		assert(typeof record[item] === "string" && record[item].trim(), "缺少复核记录 " + item);
	}
	const task = await import(new URL("./C/runtime/server/dist/offline.mjs", import.meta.url));
	await task.cleanup();
	const after = await inspect();
	assert.equal(after.version, 49);
	assert.deepEqual(after.counts, state.counts);
	post(after);
}
async function locked(work) {
	assert(env.KIT_MAINTENANCE_ID?.trim() && env.KIT_WRITES_STOPPED === "true", "需要维护单号和停写确认");
	const dir = env.KIT_MAINTENANCE_DIR;
	assert(isAbsolute(dir ?? ""), "须指定所有升级节点共享的维护目录");
	const lock = join(dir, "auth-upgrade.lock");
	await mkdir(lock, { mode: 0o700 });
	try {
		await work();
	} finally {
		await rm(lock, { recursive: true });
	}
}
function account(state) {
	assert(state.version >= 48 && arg, "先执行 compat 并提供目标");
	const result = spawnSync(
		process.execPath,
		[bin(state.version === 49 ? "C" : "B"), "accounts", action, arg, ...(flag ? [flag] : [])],
		{ env: { ...env, KIT_ENV_FILE: "off" }, stdio: "inherit" },
	);
	assert(result.status === 0, "账号维护失败");
}
async function preview() {
	const state = await inspect();
	if (state.version >= 48) post(state);
	else console.log(JSON.stringify(state));
	if (action === "dry-run") {
		const stages = state.version === 49 ? [] : state.version === 48 ? ["B"] : state.version ? ["A", "B"] : ["B"];
		for (const step of stages) run(step, ["validate"]);
		console.log("兼容流程", stages, "清理须独立批准");
	}
}
async function main() {
	assert(!rest.length);
	if (action === "prepare") return prepare();

	assert(isAbsolute(env.KIT_DATA_DIR?.trim() ?? "") && existsSync(bin("C")), "请先 prepare 并指定绝对数据目录");
	if (action === "plan" || action === "apply") return ownership(arg, action === "apply", await completedOwners());
	if (action === "check" || action === "dry-run") return preview();
	assert(["compat", "cleanup", "backup", "init", "reset", "enable", "disable"].includes(action), "未知升级命令");
	await locked(async () => {
		const state = await inspect();
		if (action === "cleanup" && state.version !== 49) assert(flag === "--approve=048-to-049", "未批准，保留兼容版");
		await snapshot(state);
		if (action === "backup") return;
		if (action === "compat") return compatibility(state);
		if (action === "cleanup") return cleanup(state);
		account(state);
	});
}
process.umask(0o077);
try {
	await main();
} catch (error) {
	console.error(
		error instanceof assert.AssertionError && !error.generatedMessage
			? error.message.split("\n")[0]
			: "操作中止，请核对介质、目标、锁、权限和迁移状态，不要自动重试写入",
	);
	process.exitCode = 1;
}
