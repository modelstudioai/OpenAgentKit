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
import { loadLocalEnv, loadModeFile, loadProductionEnv, publishNewFile, warnLegacyDataDir } from "./load-env.mjs";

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

test("Kit 配置按字段应用公共值与匹配的环境覆盖", (t) => {
	const root = fixture(t);
	writeFileSync(
		join(root, "kit.config.ts"),
		`const port: number = 8787;
export default {
  defaults: {
    provider: { gateway: "auto" },
    auth: { sso: { enabled: true } },
    server: { port, corsOrigins: ["http://localhost:5173"] },
    storage: { dataDir: "shared-data", driver: "sqlite" },
  },
  development: {
    provider: { gateway: "mock" },
    auth: { sso: { enabled: false } },
    server: { corsOrigins: [] },
    web: { devPort: 5193 },
    eval: { workspaces: ["bench/first", "bench/second"] },
  },
  production: { server: { port: 8790 } },
};`,
	);
	const dev = loadLocalEnv({ root, defaultMode: "development", env: {} }).env;
	assert.equal(dev.KIT_GATEWAY, "mock");
	assert.equal(dev.KIT_SSO_ENABLED, "false");
	assert.equal(dev.PORT, "8787");
	assert.equal(dev.KIT_CORS_ORIGINS, "");
	assert.equal(dev.KIT_WEB_DEV_PORT, "5193");
	assert.equal(dev.KIT_DATA_DIR, join(root, "shared-data"));
	assert.equal(dev.KIT_DB_DRIVER, "sqlite");
	assert.equal(dev.KIT_EVAL_WORKSPACES, ["bench/first", "bench/second"].map((dir) => join(root, dir)).join(","));
	const prod = loadProductionEnv({ root, env: { KIT_ENV: "development" } }).env;
	assert.equal(prod.KIT_GATEWAY, "auto");
	assert.equal(prod.KIT_SSO_ENABLED, "true");
	assert.equal(prod.PORT, "8790");
	assert.equal(prod.KIT_CORS_ORIGINS, "http://localhost:5173");
	assert.equal(prod.KIT_WEB_DEV_PORT, undefined);
	assert.equal(prod.KIT_EVAL_WORKSPACES, undefined);
});

test("平台注入空值时回落到 Kit 项目生产配置", (t) => {
	const root = fixture(t);
	writeFileSync(
		join(root, "kit.config.ts"),
		`export default {
  production: {
    server: { port: 8798 },
    storage: { driver: "postgres", dataDir: "persistent-data" },
  },
};`,
	);
	const envFile = join(root, ".env.production");
	writeFileSync(envFile, "KIT_DB_DRIVER=\n");
	const source = { KIT_DB_DRIVER: "", KIT_DATA_DIR: "  ", PORT: "" };
	const { env } = loadProductionEnv({ root, env: source });
	assert.equal(env.KIT_DB_DRIVER, "postgres");
	assert.equal(env.KIT_DATA_DIR, join(root, "persistent-data"));
	assert.equal(env.PORT, "8798");

	writeFileSync(envFile, 'KIT_DB_DRIVER="  "\n');
	const overridden = loadProductionEnv({ root, env: { ...source, KIT_DB_DRIVER: "mysql" } });
	assert.equal(overridden.env.KIT_DB_DRIVER, "mysql");
});

test("旧 env 继续覆盖 Kit 配置，迁移后的原始内容保持一致", (t) => {
	const root = fixture(t);
	writeFileSync(
		join(root, "kit.config.ts"),
		`export default { defaults: {
  provider: { gateway: "mock" }, auth: { sso: { enabled: false } },
  server: { port: 8791 }, storage: { dataDir: "new-data" },
} };`,
	);
	const legacy = "# 旧部署\nKIT_GATEWAY=sdk\nKIT_KEYCLOAK_ENABLED=true\nKIT_DATA_DIR=existing-data\nPORT=\n";
	writeFileSync(join(root, ".env"), legacy);
	const source = { KIT_GATEWAY: "auto", PORT: "8792" };
	const dev = loadLocalEnv({ root, defaultMode: "development", env: source, log: () => {} });
	assert.equal(dev.env.KIT_GATEWAY, "sdk");
	assert.equal(dev.env.KIT_SSO_ENABLED, "true");
	assert.equal(dev.env.KIT_DATA_DIR, join(root, "existing-data"));
	assert.equal(dev.env.PORT, "8792");
	assert.deepEqual(dev.overridden, ["KIT_GATEWAY"]);
	assert.deepEqual(source, { KIT_GATEWAY: "auto", PORT: "8792" });
	for (const file of [".env", ".env.development", ".env.production"]) assert.equal(read(root, file), legacy);
});

test("企业登录开关按 env 来源决定优先级，同一来源的新名称优先", (t) => {
	const root = fixture(t);
	writeFileSync(join(root, "kit.config.ts"), `export default { defaults: { auth: { sso: { enabled: true } } } };`);
	const file = join(root, ".env.development");
	const shell = { KIT_SSO_ENABLED: "true" };
	const load = (env = shell) => loadLocalEnv({ root, defaultMode: "development", env }).env.KIT_SSO_ENABLED;
	writeFileSync(file, "KIT_KEYCLOAK_ENABLED=false\n");
	assert.equal(load(), "false");
	writeFileSync(file, "KIT_KEYCLOAK_ENABLED=false\nKIT_SSO_ENABLED=true\n");
	assert.equal(load(), "true");
	writeFileSync(file, "KIT_SSO_ENABLED=\n");
	assert.equal(load({ KIT_KEYCLOAK_ENABLED: "false" }), "false");
	assert.deepEqual(shell, { KIT_SSO_ENABLED: "true" });
});

test("旧 SSO 配置字段仍可覆盖公共值，同一配置段的新字段优先", (t) => {
	const root = fixture(t);
	writeFileSync(
		join(root, "kit.config.ts"),
		`export default {
  defaults: { auth: { sso: { enabled: true } } },
  development: { auth: { keycloak: { enabled: false } } },
  production: { auth: { sso: { enabled: false }, keycloak: { enabled: true } } },
};`,
	);
	for (const defaultMode of ["development", "production"]) {
		const { env } = loadLocalEnv({ root, defaultMode, env: {} });
		assert.equal(env.KIT_SSO_ENABLED, "false");
		assert.equal(env.KIT_KEYCLOAK_ENABLED, undefined);
	}
});

test("Kit 配置中无效的登录开关在迁移旧 env 前报错", (t) => {
	const root = fixture(t);
	writeFileSync(join(root, ".env"), "ADMIN_TOKEN=existing-token\n");
	writeFileSync(
		join(root, "kit.config.ts"),
		`export default { development: { auth: { sso: { enabled: "false" } } } };`,
	);
	assert.throws(
		() => loadLocalEnv({ root, defaultMode: "development", env: {} }),
		/kit\.config\.ts\.development\.auth\.sso\.enabled 的值无效/,
	);
	assert.equal(existsSync(join(root, ".env.development")), false);
});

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
		"KIT_DATA_DIR=.data\nKIT_WEB_ROOT=sites/web\nKIT_EVAL_WORKSPACES=workspaces/a, /tmp/kit-eval\n",
	);
	const first = loadLocalEnv({ root, defaultMode: "development", env: {} });
	assert.equal(first.env.KIT_DATA_DIR, join(root, ".data"));
	assert.equal(first.env.KIT_WEB_ROOT, join(root, "sites/web"));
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
	const source = { KIT_ENV: "development", ADMIN_TOKEN: "platform-token", PORT: "9" };
	const loaded = loadProductionEnv({
		root,
		env: source,
	});
	assert.equal(loaded.skipped, false);
	assert.equal(loaded.mode, "production");
	assert.equal(loaded.env.ADMIN_TOKEN, "platform-token");
	assert.equal(loaded.env.PORT, "8787");
	assert.equal(loaded.env.KIT_ENV, "production");
	assert.equal(source.PORT, "9");
	assert.equal(Object.hasOwn(source, "KIT_ENV_LOADED"), false);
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

test("旧包目录已有库时提示两处路径，新库已存在也提示，不搬动", (t) => {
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
	const again = [];
	assert.equal(
		warnLegacyDataDir(root, env, (line) => again.push(line)),
		true,
	);
	assert.match(again[0], /apps\/server\/\.data/);
	assert.equal(readFileSync(join(legacy, "kit.sqlite"), "utf8"), "legacy");
	assert.equal(readFileSync(join(root, ".data", "kit.sqlite"), "utf8"), "current");
});

test("自定义相对目录的旧库也会提示，绝对路径不提示", (t) => {
	const root = fixture(t);
	const legacy = join(root, "apps/server/tenant");
	mkdirSync(legacy, { recursive: true });
	writeFileSync(join(legacy, "kit.sqlite"), "legacy");
	const lines = [];
	assert.equal(
		warnLegacyDataDir(root, { KIT_DATA_DIR: join(root, "tenant") }, (line) => lines.push(line)),
		true,
	);
	assert.match(lines[0], /apps\/server\/tenant/);
	assert.match(lines[0], /KIT_DATA_DIR 设为 apps\/server\/tenant/);
	assert.equal(existsSync(join(root, "tenant", "kit.sqlite")), false);
	assert.equal(
		warnLegacyDataDir(root, { KIT_DATA_DIR: "/var/kit-data" }, () => assert.fail("绝对路径没有发生迁移")),
		false,
	);
});

test("loadModeFile 默认读 development，生产开关读 production，且不改调用方", (t) => {
	const root = fixture(t);
	writeFileSync(join(root, ".env"), "ADMIN_TOKEN=from-legacy\n");
	writeFileSync(join(root, ".env.development"), "BAILIAN_API_KEY=from-dev\nKIT_DATA_DIR=tenant\n");
	writeFileSync(join(root, ".env.production"), "BAILIAN_API_KEY=from-prod\n");
	const source = { BAILIAN_API_KEY: "from-shell", KIT_LIVE_PREFIX: "kit-live-test" };
	const development = loadModeFile({ root, env: source, log: () => {} });
	assert.equal(development.env.BAILIAN_API_KEY, "from-dev");
	assert.equal(development.env.KIT_DATA_DIR, join(root, "tenant"));
	assert.equal(development.env.KIT_LIVE_PREFIX, "kit-live-test");
	assert.equal(development.env.KIT_ENV, "development");
	assert.equal(source.BAILIAN_API_KEY, "from-shell");
	assert.equal(Object.hasOwn(source, "KIT_ENV_LOADED"), false);
	assert.equal(read(root, ".env.development"), "BAILIAN_API_KEY=from-dev\nKIT_DATA_DIR=tenant\n");
	assert.equal(read(root, ".env"), "ADMIN_TOKEN=from-legacy\n");
	const production = loadModeFile({ root, env: { ...source, KIT_ENV: "production" }, log: () => {} });
	assert.equal(production.mode, "production");
	assert.equal(production.env.BAILIAN_API_KEY, "from-prod");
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
