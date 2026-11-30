import assert from "node:assert/strict";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { test } from "node:test";
import { loadLocalEnv, loadProductionEnv, publishNewFile, warnLegacyDataDir } from "./load-env.mjs";

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "kit-env-test-"));
	t.after(() => {
		const legacy = join(root, ".env");
		if (existsSync(legacy)) chmodSync(legacy, 0o600);
		rmSync(root, { recursive: true, force: true });
	});
	return root;
}

function read(root, name) {
	return readFileSync(join(root, name), "utf8");
}

test("旧 .env 按原字节复制到两个缺失的模式文件，之后不再读取", (t) => {
	const root = fixture(t);
	const original = "# 保留注释\r\nADMIN_TOKEN=existing-token\r\nBAILIAN_API_KEY=\r\n";
	writeFileSync(join(root, ".env"), original, { mode: 0o640 });
	const before = statSync(join(root, ".env"));
	const first = loadLocalEnv({
		root,
		defaultMode: "development",
		env: { ADMIN_TOKEN: "shell-token" },
	});
	assert.deepEqual(first.created, [".env.development", ".env.production"]);
	assert.equal(read(root, ".env"), original);
	assert.equal(read(root, ".env.development"), original);
	assert.equal(read(root, ".env.production"), original);
	assert.equal(statSync(join(root, ".env")).mtimeMs, before.mtimeMs);
	if (process.platform !== "win32") {
		assert.equal(statSync(join(root, ".env.development")).mode & 0o777, 0o600);
		assert.equal(statSync(join(root, ".env.production")).mode & 0o777, 0o600);
	}
	assert.equal(first.env.ADMIN_TOKEN, "existing-token");
	writeFileSync(join(root, ".env"), "ADMIN_TOKEN=changed-later\n");
	const second = loadLocalEnv({ root, defaultMode: "development", env: {} });
	assert.deepEqual(second.created, []);
	assert.equal(second.env.ADMIN_TOKEN, "existing-token");
	assert.equal(read(root, ".env.development"), original);
});

test("已有模式文件不被覆盖，只补缺失的那一份", (t) => {
	const root = fixture(t);
	writeFileSync(join(root, ".env"), "ADMIN_TOKEN=from-legacy\n");
	writeFileSync(join(root, ".env.production"), "ADMIN_TOKEN=keep-production\n");
	const loaded = loadLocalEnv({ root, defaultMode: "production", env: {} });
	assert.deepEqual(loaded.created, [".env.development"]);
	assert.equal(read(root, ".env.production"), "ADMIN_TOKEN=keep-production\n");
	assert.equal(read(root, ".env.development"), "ADMIN_TOKEN=from-legacy\n");
	assert.equal(loaded.env.ADMIN_TOKEN, "keep-production");
});

test("两个模式文件都存在时不打开 .env", (t) => {
	const root = fixture(t);
	writeFileSync(join(root, ".env.development"), "ADMIN_TOKEN=from-dev\n");
	writeFileSync(join(root, ".env.production"), "ADMIN_TOKEN=from-prod\n");
	writeFileSync(join(root, ".env"), "ADMIN_TOKEN=from-legacy\n");
	chmodSync(join(root, ".env"), 0o000);
	const loaded = loadLocalEnv({ root, defaultMode: "development", env: { KIT_ENV: "production" } });
	assert.deepEqual(loaded.created, []);
	assert.equal(loaded.mode, "production");
	assert.equal(loaded.env.ADMIN_TOKEN, "from-prod");
	assert.equal(read(root, ".env.development"), "ADMIN_TOKEN=from-dev\n");
});

test("模式文件里的空值不清掉 shell，百炼地址组的显式空值仍然生效", (t) => {
	const root = fixture(t);
	writeFileSync(
		join(root, ".env.development"),
		"ADMIN_TOKEN=\nBAILIAN_BASE_URL=\nBAILIAN_WORKSPACE_ID=workspace-local\n",
	);
	const loaded = loadLocalEnv({
		root,
		defaultMode: "development",
		env: {
			ADMIN_TOKEN: "shell-token",
			BAILIAN_BASE_URL: "https://shell.example.invalid/agentstudio",
			BAILIAN_WORKSPACE_ID: "workspace-shell",
		},
	});
	assert.equal(loaded.env.ADMIN_TOKEN, "shell-token");
	assert.equal(loaded.env.BAILIAN_BASE_URL, "");
	assert.equal(loaded.env.BAILIAN_WORKSPACE_ID, "workspace-local");
});

test("相对数据目录只相对仓库根拼接一次", (t) => {
	const root = fixture(t);
	writeFileSync(
		join(root, ".env.development"),
		"KIT_DATA_DIR=.data\nKIT_EVAL_WORKSPACES=workspaces/a, /tmp/kit-eval\n",
	);
	const first = loadLocalEnv({ root, defaultMode: "development", env: {} });
	assert.equal(first.env.KIT_DATA_DIR, join(root, ".data"));
	assert.equal(first.env.KIT_EVAL_WORKSPACES, `${join(root, "workspaces/a")},/tmp/kit-eval`);
	const second = loadLocalEnv({ root, defaultMode: "development", env: first.env });
	assert.equal(second.env.KIT_DATA_DIR, first.env.KIT_DATA_DIR);
	assert.equal(second.env.KIT_EVAL_WORKSPACES, first.env.KIT_EVAL_WORKSPACES);
});

test("未配置数据目录时使用仓库根 .data，再次加载不重复拼接", (t) => {
	const root = fixture(t);
	writeFileSync(join(root, ".env.development"), "ADMIN_TOKEN=token\n");
	const first = loadLocalEnv({ root, defaultMode: "development", env: {} });
	assert.equal(first.env.KIT_DATA_DIR, join(root, ".data"));
	const second = loadLocalEnv({ root, defaultMode: "development", env: first.env });
	assert.equal(second.env.KIT_DATA_DIR, first.env.KIT_DATA_DIR);
});

test("migrate 为 false 时不从旧 .env 复制", (t) => {
	const root = fixture(t);
	writeFileSync(join(root, ".env"), "ADMIN_TOKEN=from-legacy\n");
	writeFileSync(join(root, ".env.production"), "ADMIN_TOKEN=from-prod\n");
	const loaded = loadLocalEnv({
		root,
		defaultMode: "production",
		env: { KIT_ENV: "production" },
		migrate: false,
	});
	assert.deepEqual(loaded.created, []);
	assert.equal(loaded.env.ADMIN_TOKEN, "from-prod");
	assert.throws(() => read(root, ".env.development"), { code: "ENOENT" });
	assert.equal(read(root, ".env"), "ADMIN_TOKEN=from-legacy\n");
});

test("非法 KIT_ENV 在复制前失败", (t) => {
	const root = fixture(t);
	writeFileSync(join(root, ".env"), "ADMIN_TOKEN=existing-token\n");
	assert.throws(
		() => loadLocalEnv({ root, defaultMode: "development", env: { KIT_ENV: "staging" } }),
		/KIT_ENV 只接受 development 或 production/,
	);
	assert.equal(readFileSync(join(root, ".env"), "utf8"), "ADMIN_TOKEN=existing-token\n");
	assert.throws(() => read(root, ".env.development"), { code: "ENOENT" });
	assert.throws(() => read(root, ".env.production"), { code: "ENOENT" });
});

test("目标已存在时不覆盖，并清掉本次临时文件", (t) => {
	const root = fixture(t);
	const destination = join(root, ".env.development");
	writeFileSync(destination, "ADMIN_TOKEN=keep\n");
	assert.equal(publishNewFile(destination, "ADMIN_TOKEN=new\n"), false);
	assert.equal(read(root, ".env.development"), "ADMIN_TOKEN=keep\n");
	assert.deepEqual(
		readdirSync(root).filter((name) => name.endsWith(".tmp")),
		[],
	);
});

test("残留临时文件不阻挡下一次完整复制", (t) => {
	const root = fixture(t);
	const original = `${"A".repeat(1516)}\n`;
	writeFileSync(join(root, ".env"), original);
	writeFileSync(join(root, ".env.development.old.tmp"), original.slice(0, 1024));
	const loaded = loadLocalEnv({ root, defaultMode: "development", env: {} });
	assert.equal(read(root, ".env.development"), original);
	assert.equal(read(root, ".env.production"), original);
	assert.equal(loaded.env.ADMIN_TOKEN, undefined);
	assert.equal(read(root, ".env"), original);
});

test("直接生产加载固定 production，不复制旧 .env，并拒绝 change-me", (t) => {
	const root = fixture(t);
	writeFileSync(join(root, ".env"), "ADMIN_TOKEN=from-legacy\n");
	writeFileSync(join(root, ".env.production"), "ADMIN_TOKEN=change-me\nPORT=1\n");
	assert.throws(
		() => loadProductionEnv({ root, env: { KIT_ENV: "development", PORT: "8787", ADMIN_TOKEN: "platform-token" } }),
		/change-me/,
	);
	assert.throws(() => read(root, ".env.development"), { code: "ENOENT" });
	assert.equal(read(root, ".env"), "ADMIN_TOKEN=from-legacy\n");
});

test("生产文件中的空管理员令牌保留平台注入值", (t) => {
	const root = fixture(t);
	writeFileSync(join(root, ".env.production"), "ADMIN_TOKEN=\nPORT=8787\n");
	const loaded = loadProductionEnv({
		root,
		env: { KIT_ENV: "development", ADMIN_TOKEN: "platform-token", PORT: "9" },
	});
	assert.equal(loaded.skipped, false);
	assert.equal(loaded.mode, "production");
	assert.equal(loaded.env.ADMIN_TOKEN, "platform-token");
	assert.equal(loaded.env.PORT, "8787");
	assert.equal(loaded.env.KIT_ENV, "production");
});

test("KIT_ENV_FILE=off 保留测试注入的端口、网关和数据目录", (t) => {
	const root = fixture(t);
	writeFileSync(
		join(root, ".env.production"),
		"PORT=1\nKIT_GATEWAY=sdk\nKIT_DATA_DIR=/var/prod-data\nADMIN_TOKEN=change-me\n",
	);
	const source = {
		KIT_ENV_FILE: "off",
		PORT: "8797",
		KIT_GATEWAY: "mock",
		KIT_DATA_DIR: "/tmp/kit-e2e-data",
		ADMIN_TOKEN: "e2e-token",
	};
	const loaded = loadProductionEnv({ root, env: source });
	assert.equal(loaded.skipped, true);
	assert.equal(loaded.env, source);
	assert.equal(loaded.env.PORT, "8797");
	assert.equal(loaded.env.KIT_GATEWAY, "mock");
	assert.equal(loaded.env.KIT_DATA_DIR, "/tmp/kit-e2e-data");
	assert.equal(loaded.env.ADMIN_TOKEN, "e2e-token");
});

test("Windows 盘符和 UNC 不再拼到仓库根", (t) => {
	const root = fixture(t);
	writeFileSync(
		join(root, ".env.development"),
		"KIT_DATA_DIR=D:\\kit-data\nKIT_EVAL_WORKSPACES=\\\\server\\share\\eval,rel/one\n",
	);
	const loaded = loadLocalEnv({ root, defaultMode: "development", env: {}, pathApi: path.win32 });
	assert.equal(loaded.env.KIT_DATA_DIR, "D:\\kit-data");
	assert.equal(loaded.env.KIT_EVAL_WORKSPACES, `\\\\server\\share\\eval,${path.win32.join(root, "rel/one")}`);
	const again = loadLocalEnv({ root, defaultMode: "development", env: loaded.env, pathApi: path.win32 });
	assert.equal(again.env.KIT_DATA_DIR, loaded.env.KIT_DATA_DIR);
	assert.equal(again.env.KIT_EVAL_WORKSPACES, loaded.env.KIT_EVAL_WORKSPACES);
});

test("旧包目录已有库且仓库根还没有库时只提示，不搬动", (t) => {
	const root = fixture(t);
	const legacy = join(root, "apps/server/.data");
	mkdirSync(legacy, { recursive: true });
	writeFileSync(join(legacy, "kit.sqlite"), "legacy");
	const lines = [];
	const env = { KIT_DATA_DIR: join(root, ".data") };
	assert.equal(
		warnLegacyDataDir(root, env, (line) => lines.push(line)),
		true,
	);
	assert.match(lines[0], /apps\/server\/\.data/);
	assert.match(lines[0], /\.data/);
	assert.equal(existsSync(join(root, ".data", "kit.sqlite")), false);
	assert.equal(readFileSync(join(legacy, "kit.sqlite"), "utf8"), "legacy");
	mkdirSync(join(root, ".data"), { recursive: true });
	writeFileSync(join(root, ".data", "kit.sqlite"), "current");
	assert.equal(
		warnLegacyDataDir(root, env, () => assert.fail("新库已存在时不再提示")),
		false,
	);
});

test("Node 只有在加载器文件本身缺失时给出相同的 error.url", async () => {
	const loaderUrl = new URL("./missing-load-env.mjs", import.meta.url);
	await assert.rejects(import(loaderUrl.href), (error) => {
		assert.equal(error.code, "ERR_MODULE_NOT_FOUND");
		assert.equal(error.url, loaderUrl.href);
		return true;
	});
});

test("日志只包含文件名和变量名", (t) => {
	const root = fixture(t);
	const secret = "secret-value";
	writeFileSync(join(root, ".env"), `BAILIAN_API_KEY=${secret}\n`);
	const lines = [];
	loadLocalEnv({
		root,
		defaultMode: "development",
		env: { BAILIAN_API_KEY: "shell-key" },
		log: (line) => lines.push(line),
	});
	const output = lines.join("\n");
	assert.match(output, /已从 \.env 复制到 \.env\.development、\.env\.production/);
	assert.match(output, /BAILIAN_API_KEY/);
	assert.equal(output.includes(secret), false);
	assert.equal(output.includes("shell-key"), false);
});
