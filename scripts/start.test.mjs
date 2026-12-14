import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseEnv } from "node:util";
import { loadLocalEnv } from "./load-env.mjs";
import { initializeEnv } from "./start.mjs";

// 保护首次配置、既有凭据不变与中断恢复；只在临时目录使用虚构凭据。
function fixture(t, answers = []) {
	const root = mkdtempSync(join(tmpdir(), "kit-start-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	copyFileSync(new URL("../.env.example", import.meta.url), join(root, ".env.example"));
	const questions = [];
	let closed = false;
	return {
		root,
		questions,
		get closed() {
			return closed;
		},
		createPrompt: () => ({
			async ask(question, options) {
				questions.push({ question, ...options });
				assert.ok(answers.length, "不应请求额外输入");
				const answer = answers.shift();
				if (answer instanceof Error) throw answer;
				return typeof answer === "function" ? answer(root) : answer;
			},
			close() {
				closed = true;
			},
		}),
	};
}

test("首次选择 Mock 后生成管理员令牌与开发环境配置", async (t) => {
	const config = fixture(t, [""]);
	assert.equal(await initializeEnv(config.root, { ...config, env: { KIT_GATEWAY: "sdk" } }), true);
	const path = join(config.root, ".env.development");
	const env = parseEnv(readFileSync(path, "utf8"));
	assert.equal(existsSync(join(config.root, ".env")), false);
	assert.equal(existsSync(join(config.root, ".env.production")), false);
	assert.equal(env.KIT_GATEWAY, "mock");
	assert.equal(env.KIT_AUTH_MODE, undefined);
	assert.equal(env.KIT_SSO_ENABLED, undefined);
	assert.equal(env.KIT_OIDC_PASSWORD_LOGIN, undefined);
	assert.equal(env.KIT_DATA_DIR, ".scratch/local-demo/data");
	assert.match(env.KIT_MACHINE_TOKENS, /^local-dev:[a-f0-9]{64}$/);
	assert.equal(env.BAILIAN_API_KEY, "");
	assert.equal(env.PORT, undefined);
	const { env: effective } = loadLocalEnv({ root: config.root, defaultMode: "development", env: {} });
	assert.equal(effective.PORT, "8787");
	assert.equal(effective.KIT_SSO_ENABLED, "true");
	assert.equal(effective.KIT_DATA_DIR, join(config.root, ".scratch/local-demo/data"));
	if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
	assert.equal(config.questions.length, 1);
	assert.equal(config.closed, true);
});

test("首次启动已配置 Mock 时直接引导，生成的 env 不覆盖项目配置", async (t) => {
	const { root } = fixture(t);
	writeFileSync(
		join(root, "kit.config.ts"),
		`export default { development: {
  provider: { gateway: "mock" }, auth: { sso: { enabled: false } },
  server: { port: 8793, corsOrigins: ["http://localhost:5193"] }, storage: { dataDir: "configured-data" },
} };`,
	);
	assert.equal(
		await initializeEnv(root, { env: {}, createPrompt: () => assert.fail("已有 Mock 配置无需进入交互") }),
		true,
	);
	const generated = parseEnv(readFileSync(join(root, ".env.development"), "utf8"));
	assert.match(generated.KIT_MACHINE_TOKENS, /^local-dev:[a-f0-9]{64}$/);
	for (const key of ["KIT_GATEWAY", "KIT_DATA_DIR", "KIT_CORS_ORIGINS", "PORT"])
		assert.equal(generated[key], undefined);
	const { env } = loadLocalEnv({ root, defaultMode: "development", env: {} });
	assert.equal(env.KIT_GATEWAY, "mock");
	assert.equal(env.KIT_SSO_ENABLED, "false");
	assert.equal(env.KIT_DATA_DIR, join(root, "configured-data"));
	assert.equal(env.PORT, "8793");
	assert.equal(env.KIT_CORS_ORIGINS, "http://localhost:5193");
});

for (const [address, value, field, unusedField] of [
	["1", "workspace-test", "BAILIAN_WORKSPACE_ID", "BAILIAN_BASE_URL"],
	["2", "https://example.com/workspaces/test", "BAILIAN_BASE_URL", "BAILIAN_WORKSPACE_ID"],
]) {
	test(`真实百炼通过 ${field} 配置，API Key 的特殊字符原样保留`, async (t) => {
		const apiKey = "test-key#with 'quotes' and spaces";
		const config = fixture(t, ["2", apiKey, address, value]);
		assert.equal(await initializeEnv(config.root, config), true);
		const env = parseEnv(readFileSync(join(config.root, ".env.development"), "utf8"));
		assert.equal(env.KIT_GATEWAY, "sdk");
		assert.equal(env.KIT_DATA_DIR, ".data");
		assert.equal(env.BAILIAN_API_KEY, apiKey);
		assert.equal(env[field], value);
		assert.equal(env[unusedField], "");
		assert.match(env.KIT_MACHINE_TOKENS, /^local-dev:[a-f0-9]{64}$/);
		assert.equal(config.questions[1].secret, true);
		assert.ok(config.questions.every(({ question }) => !question.includes(apiKey)));
		assert.equal(config.closed, true);
	});
}

test("已有 .env 连同注释、空值、换行与文件权限原样复用，不进入引导", async (t) => {
	const config = fixture(t);
	const path = join(config.root, ".env");
	const original = "# 自定义配置\r\nADMIN_TOKEN=existing-token\r\nBAILIAN_API_KEY=\r\nEXTRA=keep";
	writeFileSync(path, original, { mode: 0o640 });
	const before = statSync(path);
	assert.equal(
		await initializeEnv(config.root, {
			createPrompt: () => assert.fail("已有配置不应打开终端或生成令牌"),
		}),
		false,
	);
	assert.equal(readFileSync(path, "utf8"), original);
	assert.equal(existsSync(join(config.root, "kit.config.ts")), true);
	assert.equal(statSync(path).mode, before.mode);
	assert.equal(statSync(path).mtimeMs, before.mtimeMs);
});

test("拒绝空凭据、换行注入与无效地址后，完成引导才创建配置", async (t) => {
	const config = fixture(t, [
		"invalid",
		"2",
		"",
		"test-key\nKIT_AUTH_MODE=anonymous",
		"test-key",
		"2",
		"not-a-url",
		"https://user:password@example.com/?secret=value",
		(root) => {
			assert.equal(existsSync(join(root, ".env.development")), false);
			return "https://example.com/agents";
		},
	]);
	assert.equal(await initializeEnv(config.root, config), true);
	const env = parseEnv(readFileSync(join(config.root, ".env.development"), "utf8"));
	assert.equal(env.KIT_AUTH_MODE, undefined);
	assert.equal(env.BAILIAN_API_KEY, "test-key");
	assert.equal(env.BAILIAN_BASE_URL, "https://example.com/agents");
	assert.equal(config.closed, true);
});

test("引导取消后不留下半份配置，并关闭输入", async (t) => {
	const config = fixture(t, ["2", "test-key", new Error("cancelled")]);
	await assert.rejects(initializeEnv(config.root, config), /cancelled/);
	assert.equal(existsSync(join(config.root, ".env.development")), false);
	assert.equal(config.closed, true);
});

test("引导期间其他进程创建 .env.development 时，保留新出现的配置", async (t) => {
	const original = "ADMIN_TOKEN=another-process-token\nKIT_GATEWAY=mock\n";
	const config = fixture(t, [
		(root) => {
			writeFileSync(join(root, ".env.development"), original);
			return "1";
		},
	]);
	assert.equal(await initializeEnv(config.root, config), false);
	assert.equal(readFileSync(join(config.root, ".env.development"), "utf8"), original);
	assert.equal(config.closed, true);
});
