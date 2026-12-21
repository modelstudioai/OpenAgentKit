import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { oidcEnv } from "./e2e/oidc-env.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const apiBaseUrl = "http://localhost:8805";

/** Vue 对齐专项双跑（成员登录与 mock gateway）：附件挂载/409 重试与会话搜索等跨端合同，同一份服务端状态依次跑 React 与 Vue。 */
export default defineConfig({
	testDir: "./e2e",
	metadata: { signedInMember: true },
	testMatch: [
		"html-preview.spec.ts",
		"new-chat-catalog.spec.ts",
		"oidc-onboarding.spec.ts",
		"member-registration.spec.ts",
		/(^|\/)(attachment-retry|browser-notification|chat-draft|session-artifacts|session-search|skill-menu)\.experience\.spec\.ts$/,
	],
	timeout: 90_000,
	expect: { timeout: 20_000 },
	workers: 1,
	retries: 0,
	reporter: [["list"]],
	outputDir: `${root}/.scratch/web-parity-ui/output`,
	use: { ...devices["Desktop Chrome"], channel: "chrome", locale: "zh-CN", trace: "off" },
	projects: [
		{
			name: "react",
			use: { ...devices["Desktop Chrome"], channel: "chrome", locale: "zh-CN", baseURL: apiBaseUrl },
			metadata: { webUrl: "http://localhost:5243" },
		},
		{
			name: "vue",
			testIgnore: "html-preview.spec.ts",
			use: { ...devices["Desktop Chrome"], channel: "chrome", locale: "zh-CN", baseURL: apiBaseUrl },
			metadata: { webUrl: "http://localhost:5245" },
		},
	],
	webServer: [
		{
			command: "node apps/server/dist/bin.js",
			cwd: root,
			url: `${apiBaseUrl}/healthz`,
			timeout: 30_000,
			reuseExistingServer: false,
			env: {
				KIT_ENV_FILE: "off",
				KIT_GATEWAY: "mock",
				KIT_AGENT_ACCESS_MODE: "prepare",
				...oidcEnv,
				KIT_MEMBER_REGISTRATION_ENABLED: "true",
				KIT_MACHINE_TOKENS: "web-e2e:e2e-service-000000000000000000000000000001",
				KIT_RATE_LIMIT_RPS: "100",
				KIT_RATE_LIMIT_BURST: "200",
				KIT_DATA_DIR: `${root}/.scratch/web-parity-ui/data-${process.pid}-${Date.now()}`,
				PORT: "8805",
				KIT_CORS_ORIGINS: "http://localhost:5243,http://localhost:5245",
			},
		},
		{
			command: "pnpm --filter web exec vite --port 5243 --strictPort",
			cwd: root,
			url: "http://localhost:5243",
			timeout: 60_000,
			reuseExistingServer: false,
		},
		{
			command: "pnpm --filter web-vue exec vite --port 5245 --strictPort",
			cwd: root,
			url: "http://localhost:5245",
			timeout: 60_000,
			reuseExistingServer: false,
		},
	],
});
