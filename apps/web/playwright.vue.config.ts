import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { oidcEnv } from "./e2e/oidc-env.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const webVueDir = fileURLToPath(new URL("../web-vue", import.meta.url));
const channel = (process.env.KIT_E2E_CHANNEL || "chrome") as "chrome" | "chromium";
const backendPort = process.env.KIT_E2E_PORT ?? "17788";
process.env.KIT_E2E_API_URL ??= `http://localhost:${backendPort}`;

/** Vue 体验页双跑：复用 React 的体验用例，仅替换前端与端口。 */
export default defineConfig({
	testDir: "./e2e",
	metadata: { signedInMember: true },
	testMatch:
		/(^|\/)(experience|vue-anchor|recent-sessions-experience|(?:browser-notification|chat-lifecycle|process-display|locale|memory|session-artifacts|local-tools(?:-picker)?)\.experience)\.spec\.ts$/,
	timeout: 60_000,
	expect: { timeout: 15_000 },
	fullyParallel: false,
	workers: 1,
	retries: 0,
	reporter: [["list"]],
	use: { baseURL: "http://localhost:5175", locale: "zh-CN", trace: "on-first-retry" },
	grep: /执行过程偏好|体验外壳|直达渲染英文|插值文本按纯文本渲染|品牌 Logo|浏览器通知|Shift\+Enter |首屏 → 发送|回答复制|反馈富内容|点击示例问题|斜杠技能|切换 Agent|侧栏分区|断网一次|会话归档与删除|工具审批|消息锚点|附件：上传暂存|会话生命周期|资源面板|记忆库分区|产物无需刷新|回合未结束|下载产物遇到|最近：全局每页|最近：翻页失败/,
	projects: [
		{ name: "vue-desktop", use: { ...devices["Desktop Chrome"], channel } },
		{
			name: "vue-mobile",
			testMatch:
				/(?:recent-sessions-experience|(?:chat-lifecycle|process-display|locale|memory|session-artifacts)\.experience)\.spec\.ts$/,
			use: { browserName: "chromium", channel, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
		},
	],
	webServer: [
		{
			command: "node apps/server/dist/bin.js",
			cwd: root,
			url: `http://localhost:${backendPort}/healthz`,
			timeout: 30_000,
			env: {
				KIT_ENV_FILE: "off",
				KIT_GATEWAY: "mock",
				KIT_AGENT_ACCESS_MODE: "prepare",
				...oidcEnv,
				KIT_MACHINE_TOKENS: "web-e2e:e2e-service-000000000000000000000000000001",
				KIT_RATE_LIMIT_RPS: "100",
				KIT_RATE_LIMIT_BURST: "200",
				KIT_DATA_DIR: `${root}/.scratch/web-vue-e2e/data-${process.pid}-${Date.now()}`,
				PORT: backendPort,
				KIT_CORS_ORIGINS: "http://localhost:5175",
			},
		},
		{
			command: "node node_modules/vite/bin/vite.js --host 127.0.0.1",
			cwd: webVueDir,
			url: "http://localhost:5175",
			timeout: 60_000,
			reuseExistingServer: false,
			env: { PORT: backendPort },
		},
	],
});
