/** 隔离 Server 与两个生产站点。只截图空表单和虚构账号的失败状态。 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { preview } from "vite";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const dir = await mkdtemp(join(tmpdir(), "kit-console-smoke-"));
let web, server, browser, site;
const output = join(root, ".scratch/login-views");
await mkdir(output, { recursive: true });
try {
	site = await preview({
		root: join(root, "apps/console"),
		configFile: false,
		preview: { port: 0, host: "127.0.0.1", strictPort: true },
	});
	const origin = `http://localhost:${site.httpServer.address().port}`;

	web = await preview({
		root: join(root, "apps/web"),
		configFile: false,
		preview: { port: 0, host: "127.0.0.1", strictPort: true },
	});
	const employee = "http://localhost:" + web.httpServer.address().port;
	const password = "Aa!1" + randomUUID().slice(0, 18);
	const env = {
		PATH: process.env.PATH,
		HOME: dir,
		KIT_ENV_FILE: "off",
		KIT_DATA_DIR: join(dir, "db"),
		KIT_GATEWAY: "mock",
		KIT_MEMBER_REGISTRATION_ENABLED: "true",
		KIT_SSO_ENABLED: "false",
		KIT_CORS_ORIGINS: [origin, employee].join(","),
		PORT: "0",
	};
	const bin = join(root, "apps/server/dist/bin.js");
	const init = spawnSync(process.execPath, [bin, "accounts", "init", "console-admin"], { env, input: password });
	assert.equal(init.status, 0, "首管初始化失败");
	server = spawn(process.execPath, [bin], { env });
	const port = await new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("服务未就绪")), 20000);
		server.stderr.on("data", (chunk) => {
			const match = /http:\/\/localhost:(\d+)/.exec(String(chunk));
			if (match) {
				clearTimeout(timer);
				resolve(match[1]);
			}
		});
		server.once("exit", () => {
			clearTimeout(timer);
			reject(new Error("服务退出"));
		});
	});
	const api = `http://localhost:${port}`;
	browser = await chromium.launch({ channel: "chrome" });

	for (const [role, url] of [
		["admin", origin],
		["member", employee],
	]) {
		const page = await browser.newPage({ locale: "zh-CN" });
		await page.goto(url + "/?api=" + encodeURIComponent(api));
		const card = page.locator("form");
		const input = card.locator("#login-password");
		await expect(input).toBeVisible();
		if (role === "admin") {
			await expect(page.getByRole("heading", { name: "管理员登录" })).toBeVisible();
			await expect(card).not.toContainText("注册");
		} else await expect(card).toContainText("注册");
		async function capture(state) {
			for (const width of [1440, 375]) {
				await page.setViewportSize({ width, height: 820 });
				await expect(card).toBeInViewport();
				assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
				await page.screenshot({ path: join(output, [role, state, width].join("-") + ".png") });
			}
		}
		await capture("ready");
		await card.locator("#login-username").fill("demo-login");
		await input.fill(randomUUID());
		await card.getByRole("button", { name: "显示密码" }).click();
		await expect(input).toHaveAttribute("type", "text");
		await card.getByRole("button", { name: "隐藏密码" }).click();
		await input.press("Enter");
		await expect(card.getByRole("alert")).toBeVisible();
		await expect(input).toHaveValue("");
		await expect(card.locator("#login-username")).toHaveValue("demo-login");
		await capture("error");
		if (role === "admin") {
			await card.locator("#login-username").fill("console-admin");
			await input.fill(password);
			await input.press("Enter");
			await expect(page.getByRole("button", { name: "退出登录" })).toBeVisible();
		}
		await page.close();
	}
} finally {
	await browser?.close();
	if (server && server.exitCode === null && server.signalCode === null) {
		const done = once(server, "exit");
		server.kill();
		await done;
	}
	await web?.close();
	await site?.close();
	await rm(dir, { recursive: true, force: true });
}
