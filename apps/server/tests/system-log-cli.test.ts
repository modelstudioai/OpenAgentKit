import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

// 普通包测试直接验证当前源码；构建验收时用相同断言验证最终发布入口。
const args = process.env.KIT_TEST_BUILT_CLI === "1" ? ["dist/bin.js"] : ["--import", "tsx", "src/bin.ts"];

/** 部分受支持的 Node 版本首次加载 node:sqlite 时会在 stderr 输出这条运行时告警。 */
function applicationStderr(output: string, pid: number | undefined): string {
	const lines = output.split(/\r?\n/);
	const warning = `(node:${pid}) ExperimentalWarning: SQLite is an experimental feature and might change at any time`;
	const index = lines.indexOf(warning);
	if (index < 0) return output;
	const hint = "(Use `node --trace-warnings ...` to show where the warning was created)";
	lines.splice(index, lines[index + 1] === hint ? 2 : 1);
	return lines.join("\n");
}

it("仅剔除当前子进程首次 SQLite 实验告警，其他 stderr 输出仍参与断言", () => {
	const warning = "(node:42) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n";
	const hint = "(Use `node --trace-warnings ...` to show where the warning was created)\n";
	const other = "(node:42) ExperimentalWarning: another feature\n";
	expect(applicationStderr(warning + hint + other + hint + warning, 42)).toBe(other + hint + warning);
	expect(applicationStderr(warning, 43)).toBe(warning);
});

it("CLI 输出单条就绪日志，配置、数据库和端口失败各输出一条安全 JSON", async () => {
	const directory = await mkdtemp(join(tmpdir(), "kit-cli-log-"));
	const env = {
		PATH: process.env.PATH,
		SystemRoot: process.env.SystemRoot,
		KIT_GATEWAY: "mock",
		KIT_AUTH_MODE: "anonymous",
		KIT_DB_DRIVER: "sqlite",
		KIT_DATA_DIR: directory,
		PORT: "0",
	};
	const marker = "private-cli-marker";
	function failed(overrides: NodeJS.ProcessEnv, phase: string, code: string, message: RegExp | string = /.+/) {
		const result = spawnSync(process.execPath, args, {
			env: { ...env, ...overrides },
			encoding: "utf8",
			timeout: 12_000,
		});
		expect(result.status).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).not.toContain(marker);
		// JSON.parse 也会拒绝第二条记录或异常堆栈掺入同一个标准流。
		expect(JSON.parse(applicationStderr(result.stderr, result.pid))).toMatchObject({
			level: "error",
			event: "server.start_failed",
			phase,
			error_code: code,
			timestamp: expect.any(String),
			message: expect.stringMatching(message),
			component: expect.any(String),
		});
	}

	const child = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
	const closed = once(child, "close");
	let stdout = "";
	let stderr = "";
	child.stdout.setEncoding("utf8").on("data", (chunk) => {
		stdout += chunk;
	});
	child.stderr.setEncoding("utf8").on("data", (chunk) => {
		stderr += chunk;
	});
	try {
		await vi.waitFor(() => expect(stdout).toContain('"server.ready"'), { timeout: 12_000 });
		const ready = JSON.parse(stdout);
		expect(ready).toMatchObject({
			level: "info",
			component: "server",
			event: "server.ready",
			timestamp: expect.any(String),
		});
		expect(ready.message).toContain("gateway=mock db=sqlite");
		expect(ready.port).toBeGreaterThan(0);
		expect((await fetch(`http://127.0.0.1:${ready.port}/healthz`)).status).toBe(200);
		failed({ KIT_GATEWAY: marker }, "config", "invalid_gateway_mode", /KIT_GATEWAY.*auto.*mock.*sdk/);
		failed({ KIT_GATEWAY: "sdk" }, "config", "missing_bailian_api_key", "BAILIAN_API_KEY");
		failed({ KIT_GATEWAY: "sdk", BAILIAN_API_KEY: marker }, "config", "missing_bailian_location", "BAILIAN_BASE_URL");
		failed({ KIT_DB_DRIVER: "postgres" }, "config", "missing_database_url", "KIT_DATABASE_URL");
		failed({ KIT_ADMIN_TOKENS: `token:\n${marker}` }, "config", "invalid_admin_role", "KIT_ADMIN_TOKENS");
		const invalidDatabase = join(directory, "invalid");
		await mkdir(invalidDatabase);
		await writeFile(join(invalidDatabase, "kit.sqlite"), marker);
		failed({ KIT_DATA_DIR: invalidDatabase }, "database", "database_failed");
		failed({ PORT: String(ready.port) }, "listen", "EADDRINUSE");
	} finally {
		child.kill("SIGTERM");
		await closed;
		await rm(directory, { recursive: true, force: true });
	}
	expect(applicationStderr(stderr, child.pid)).toBe("");
}, 60_000);
