import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import parity from "./playwright.web-parity.config.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const [server, ...views] = Array.isArray(parity.webServer) ? parity.webServer : [];
if (!server) throw new Error("员工权限测试需要共享的 Mock Server 配置");

export default defineConfig({
	...parity,
	testMatch: "agent-access.experience.spec.ts",
	outputDir: `${root}/.scratch/agent-access-ui/output`,
	webServer: [
		{
			...server,
			command: "node apps/web/e2e/init-console.mjs && node apps/server/dist/bin.js",
			env: {
				...server.env,
				KIT_AGENT_ACCESS_MODE: "enforced",
				KIT_CORS_ORIGINS: "http://localhost:5243,http://localhost:5245,http://localhost:5244",
				KIT_DATA_DIR: `${root}/.scratch/agent-access-ui/data-${process.pid}-${Date.now()}`,
			},
		},
		...views,
		{
			command: "pnpm --filter console exec vite --port 5244 --strictPort",
			cwd: root,
			url: "http://localhost:5244",
			timeout: 60_000,
			reuseExistingServer: false,
		},
	],
});
