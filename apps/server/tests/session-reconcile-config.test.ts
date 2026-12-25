import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function env(extra: NodeJS.ProcessEnv = {}) {
	const dir = mkdtempSync(join(tmpdir(), "kit-reconcile-config-"));
	dirs.push(dir);
	return {
		KIT_DATA_DIR: dir,
		KIT_GATEWAY: "mock",
		KIT_SSO_ENABLED: "false",
		...extra,
	};
}

describe("会话消息正文补同步定时任务配置", () => {
	it("开关默认打开，开始时刻默认 00:00，并发默认 50", () => {
		const config = loadConfig(env());
		expect(config.sessionReconcile.enabled).toBe(true);
		expect(config.sessionReconcile.startAt).toBe("00:00");
		expect(config.sessionReconcile.restAt).toBe("04:00");
		expect(config.sessionReconcile.until).toBe("06:00");
		expect(config.sessionReconcile.concurrency).toBe(50);
	});

	it("窗口改成 01:00 到 04:00 时，切段点落在 03:00", () => {
		const config = loadConfig(env({ KIT_SESSION_RECONCILE_START_AT: "01:00", KIT_SESSION_RECONCILE_UNTIL: "04:00" }));
		expect(config.sessionReconcile.startAt).toBe("01:00");
		expect(config.sessionReconcile.restAt).toBe("03:00");
		expect(config.sessionReconcile.until).toBe("04:00");
	});

	it("开关写成 false 时关闭", () => {
		const config = loadConfig(env({ KIT_SESSION_RECONCILE_ENABLED: "false" }));
		expect(config.sessionReconcile.enabled).toBe(false);
	});

	it("并发不是正整数时拒绝启动", () => {
		expect(() => loadConfig(env({ KIT_SESSION_RECONCILE_CONCURRENCY: "0" }))).toThrow(
			"KIT_SESSION_RECONCILE_CONCURRENCY 必须是正整数",
		);
	});

	it("并发改成 80 时按新值启动", () => {
		const config = loadConfig(env({ KIT_SESSION_RECONCILE_CONCURRENCY: "80" }));
		expect(config.sessionReconcile.concurrency).toBe(80);
	});

	it("UNTIL 不晚于开始时刻或窗口跨午夜时拒绝启动", () => {
		expect(() => loadConfig(env({ KIT_SESSION_RECONCILE_UNTIL: "00:00" }))).toThrow("KIT_SESSION_RECONCILE_UNTIL");
		expect(() =>
			loadConfig(env({ KIT_SESSION_RECONCILE_START_AT: "23:00", KIT_SESSION_RECONCILE_UNTIL: "01:00" })),
		).toThrow("KIT_SESSION_RECONCILE_UNTIL");
	});
});
