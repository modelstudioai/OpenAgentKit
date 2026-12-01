import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

// 普通包测试直接验证当前源码；构建验收时用相同断言验证最终发布入口。
const args = process.env.KIT_TEST_BUILT_CLI === "1" ? ["dist/bin.js"] : ["--import", "tsx", "src/bin.ts"];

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
	function failed(overrides: NodeJS.ProcessEnv, phase: string, code: string) {
		const result = spawnSync(process.execPath, args, {
			env: { ...env, ...overrides },
			encoding: "utf8",
			timeout: 12_000,
		});
		expect(result.status).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).not.toContain(marker);
		// JSON.parse 也会拒绝第二条记录或异常堆栈掺入同一个标准流。
		expect(JSON.parse(result.stderr)).toMatchObject({
			level: "error",
			event: "server.start_failed",
			phase,
			error_code: code,
			timestamp: expect.any(String),
			message: expect.any(String),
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
		failed({ KIT_GATEWAY: marker }, "config", "KIT_GATEWAY");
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
	expect(stderr).toBe("");
}, 60_000);
