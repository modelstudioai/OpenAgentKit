import { defineConfig } from "@playwright/test";

export default defineConfig({
	testDir: "e2e",
	timeout: 60_000,
	use: {
		browserName: "chromium",
		locale: "zh-CN",
		launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_BINARY },
	},
});
