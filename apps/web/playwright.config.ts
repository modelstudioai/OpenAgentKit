import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { oidcEnv } from "./e2e/oidc-env.ts";

const E2E_CHANNEL = (process.env.KIT_E2E_CHANNEL || "chrome") as "chrome" | "chromium";
const backendPort = process.env.KIT_E2E_PORT ?? "17787";
process.env.KIT_E2E_API_URL ??= `http://localhost:${backendPort}`;

/**
 * E2E：mock gateway 全栈（server + web + console）。
 * 浏览器默认系统 Chrome（channel: chrome）；CI 用 `KIT_E2E_CHANNEL=chromium` 切到
 * playwright 自带 chromium（`playwright install` 下载，CI 有公网）。
 */
export default defineConfig({
	testDir: "./e2e",
	metadata: { signedInMember: true },
	// 登录专项从未登录状态开始，业务用例通过成员密码登录后运行。
	testIgnore: [
		"**/vue-anchor.spec.ts",
		"**/member-login.spec.ts",
		"**/console-member-links.spec.ts",
		"**/console-legacy-ownership.spec.ts",
		"**/member-usage.spec.ts",
		"**/member-usage-flow.spec.ts",
		"**/usage-limits.spec.ts",
		"**/agent-access.experience.spec.ts",
		"**/attachment-retry.experience.spec.ts",
		"**/desktop-host.experience.spec.ts",
		"**/quota-banner.experience.spec.ts",
		"**/session-search.experience.spec.ts",
	],
	timeout: 60_000,
	expect: { timeout: 15_000 },
	fullyParallel: false,
	// 双 project 共享同一组 webServer：串行避免资源竞争导致的偶发失败
	workers: 1,
	retries: 1,
	reporter: [["list"]],
	// 词表断言以中文为基准；语言用例用 ?lang=en 显式进入英文，不依赖浏览器默认语言。
	use: { baseURL: "http://localhost:5173", trace: "on-first-retry", locale: "zh-CN" },
	projects: [
		{ name: "desktop", use: { ...devices["Desktop Chrome"], channel: E2E_CHANNEL } },
		{
			name: "mobile",
			testMatch: /(experience|browser-notification)\.spec\.ts/,
			use: {
				browserName: "chromium",
				channel: E2E_CHANNEL,
				viewport: { width: 390, height: 844 },
				isMobile: true,
				hasTouch: true,
				userAgent:
					"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
			},
		},
	],
	webServer: [
		{
			command: "node e2e/init-console.mjs && node ../server/dist/bin.js",
			url: `http://localhost:${backendPort}/healthz`,
			timeout: 30_000,
			env: {
				KIT_ENV_FILE: "off",
				KIT_GATEWAY: "mock",
				KIT_AGENT_ACCESS_MODE: "prepare",
				...oidcEnv,
				ADMIN_TOKEN: "e2e-token",
				KIT_ADMIN_TOKENS: "e2e-auditor:auditor,e2e-secondary:admin",
				// 浏览器用例共用管理员身份并连续刷新表单；限流合同由 server 专项测试保护。
				KIT_RATE_LIMIT_RPS: "100",
				KIT_RATE_LIMIT_BURST: "200",
				KIT_DATA_DIR: fileURLToPath(
					new URL(`../../.scratch/full-e2e/data-${process.pid}-${Date.now()}`, import.meta.url),
				),
				PORT: backendPort,
				KIT_CORS_ORIGINS: "http://localhost:5173,http://localhost:5174,http://127.0.0.1:*",
			},
		},
		{
			command: "pnpm --filter web dev",
			url: "http://localhost:5173",
			timeout: 60_000,
			reuseExistingServer: false,
			env: { PORT: backendPort },
		},
		{
			command: "pnpm --filter console dev",
			url: "http://localhost:5174",
			timeout: 60_000,
			reuseExistingServer: false,
			cwd: "../..",
			env: { PORT: backendPort },
		},
	],
});
