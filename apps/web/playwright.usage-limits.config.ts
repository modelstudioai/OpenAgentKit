import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { oidcEnv } from "./e2e/oidc-env.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

/** 独立成员数据库验证月度限额；浏览器 fixture 补充状态展示与失败恢复交互。 */
export default defineConfig({
	testDir: "./e2e",
	testMatch: "usage-limits.spec.ts",
	timeout: 60_000,
	expect: { timeout: 15_000 },
	workers: 1,
	retries: 0,
	reporter: [["list"]],
	outputDir: `${root}/.scratch/usage-limits-ui/output`,
	metadata: {
		consoleUrl: "http://localhost:5204",
		webUrl: "http://localhost:5203",
		apiBaseUrl: "http://localhost:8799",
	},
	// 固定中文：管理端与体验页都有按中文文案定位的交互，locale 漂移会让整条用例在登录步就找不到入口。
	use: {
		...devices["Desktop Chrome"],
		baseURL: "http://localhost:8799",
		channel: "chrome",
		locale: "zh-CN",
		trace: "off",
	},
	webServer: [
		{
			command: "node apps/web/e2e/init-console.mjs src && pnpm --filter @openagentpack/kit-server exec tsx src/bin.ts",
			cwd: root,
			url: "http://localhost:8799/healthz",
			timeout: 30_000,
			reuseExistingServer: false,
			env: {
				KIT_ENV_FILE: "off",
				KIT_GATEWAY: "mock",
				KIT_AGENT_ACCESS_MODE: "prepare",
				...oidcEnv,
				KIT_MACHINE_TOKENS: "web-e2e:e2e-service-000000000000000000000000000001",
				KIT_DATA_DIR: `${root}/.scratch/usage-limits-ui/data-${process.pid}-${Date.now()}`,
				PORT: "8799",
				KIT_CORS_ORIGINS: "http://localhost:5203,http://localhost:5204",
			},
		},
		{
			command: "pnpm --filter web exec vite --port 5203 --strictPort",
			cwd: root,
			url: "http://localhost:5203",
			timeout: 60_000,
			reuseExistingServer: false,
		},
		{
			command: "pnpm --filter console exec vite --port 5204 --strictPort",
			cwd: root,
			url: "http://localhost:5204",
			timeout: 60_000,
			reuseExistingServer: false,
		},
	],
});
