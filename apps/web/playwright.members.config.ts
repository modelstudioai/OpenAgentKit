import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { oidcEnv } from "./e2e/oidc-env.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const dataDirectory = `${root}/.scratch/member-login-e2e/data-${process.pid}-${Date.now()}`;

/** 成员登录与 Console 企业绑定全栈回归，使用独立端口、SQLite 和测试配置。 */
export default defineConfig({
	testDir: "./e2e",
	testMatch: ["member-login.spec.ts", "console-member-links.spec.ts", "console-legacy-ownership.spec.ts"],
	timeout: 90_000,
	expect: { timeout: 15_000 },
	workers: 1,
	retries: 0,
	reporter: [["list"]],
	outputDir: `${root}/.scratch/member-login-e2e/output`,
	use: { baseURL: "http://localhost:8797", trace: "off", locale: "zh-CN" },
	projects: [
		{ name: "desktop", grep: /@desktop/, use: { ...devices["Desktop Chrome"], channel: "chrome" } },
		{
			name: "mobile",
			grep: /@mobile/,
			use: {
				browserName: "chromium",
				channel: "chrome",
				viewport: { width: 390, height: 844 },
				isMobile: true,
				hasTouch: true,
			},
		},
	],
	webServer: [
		{
			command: "node apps/web/e2e/init-console.mjs src && pnpm --filter @openagentpack/kit-server exec tsx src/bin.ts",
			cwd: root,
			url: "http://localhost:8797/healthz",
			timeout: 30_000,
			reuseExistingServer: false,
			env: {
				KIT_ENV_FILE: "off",
				KIT_GATEWAY: "mock",
				KIT_AGENT_ACCESS_MODE: "prepare",
				...oidcEnv,
				KIT_MACHINE_TOKENS: "web-e2e:e2e-service-000000000000000000000000000001",
				KIT_DATA_DIR: dataDirectory,
				PORT: "8797",
				KIT_CORS_ORIGINS: "http://localhost:5183,http://localhost:5184",
			},
		},
		{
			command: "pnpm --filter web exec vite --port 5183 --strictPort",
			cwd: root,
			url: "http://localhost:5183",
			timeout: 60_000,
			reuseExistingServer: false,
		},
		{
			command: "pnpm --filter console exec vite --port 5184 --strictPort",
			cwd: root,
			url: "http://localhost:5184",
			timeout: 60_000,
			reuseExistingServer: false,
		},
	],
});
