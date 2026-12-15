/** 使用隔离的临时 SQLite、Console 静态包和可选的本机 Keycloak 验证管理 Cookie。 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { preview } from "vite";
import { startRealm } from "./desktop-realm.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const dir = await mkdtemp(join(tmpdir(), "kit-console-smoke-"));
let realm, server, browser, site;
try {
	site = await preview({
		root: join(root, "apps/console"),
		configFile: false,
		preview: { port: 0, host: "127.0.0.1", strictPort: true },
	});
	const origin = `http://localhost:${site.httpServer.address().port}`;
	const mode = process.argv[2];
	const disabled = mode === "off" || process.argv[3] === "--enterprise-only";
	realm = mode && mode !== "off" ? await startRealm(dir, mode, origin) : null;
	const password = `Aa1!${randomUUID().slice(0, 24)}`;
	const env = {
		PATH: process.env.PATH,
		HOME: dir,
		KIT_ENV_FILE: "off",
		KIT_DATA_DIR: join(dir, "db"),
		KIT_GATEWAY: "mock",
		KIT_AGENT_ACCESS_MODE: "prepare",
		KIT_SSO_ENABLED: "false",
		KIT_CORS_ORIGINS: origin,
		PORT: "0",
		...realm?.env,
	};
	const bin = join(root, "apps/server/dist/bin.js");
	const init = spawnSync(process.execPath, [bin, "accounts", "init", "console-admin"], { env, input: password });
	assert.equal(init.status, 0, "首管初始化失败");
	if (disabled)
		Object.assign(env, { KIT_ADMIN_PASSWORD_LOGIN_ENABLED: "false", KIT_MACHINE_TOKENS: "fixture:" + randomUUID() });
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
	const page = await browser.newPage({ locale: "zh-CN" });
	const trace = [];
	page.on("pageerror", (error) => trace.push(`页面错误 ${error.name}`));
	page.on("requestfailed", (r) => trace.push(`失败 ${new URL(r.url()).pathname} ${r.failure()?.errorText}`));
	page.on("response", (r) => {
		const url = new URL(r.url());
		if ((url.origin === api && url.pathname.startsWith("/api/")) || url.pathname.endsWith("/token"))
			trace.push(`${url.pathname} ${r.status()}`);
	});
	page.setDefaultTimeout(15000);
	try {
		await page.goto(`${origin}/?api=${encodeURIComponent(api)}`);
		const login = page.locator('input[name="username"]');
		const form = page.locator('form[aria-labelledby="admin-login-heading"]');
		await expect(form).toBeVisible({ timeout: 15000 });
		await expect(login).toHaveCount(disabled ? 0 : 1);
		if (mode === "off") {
			await expect(form.getByRole("status")).toContainText("当前站点未开放");
			await expect(form.getByRole("button")).toHaveCount(0);
			process.stdout.write("通过 双关闭无操作入口\n");
		} else {
			if (realm && !disabled) {
				const order = await form.locator("button").allTextContents();
				assert.deepEqual(order.slice(-2), ["密码登录", "企业登录"]);
			}
			if (realm) {
				await page.getByRole("button", { name: "企业登录" }).click();
				await page.locator("#username").fill(realm.username);
				await page.locator("#password").fill(realm.password);
				await page.locator("#kc-login").click();
			} else {
				await login.fill("console-admin");
				await page.locator('input[name="password"]').fill(password);
				await page.getByRole("button", { name: "登录", exact: true }).click();
			}
			const logout = page.getByRole("button", { name: "退出登录" });
			await expect(logout).toBeVisible({ timeout: 15000 });
			const cookie = (await page.context().cookies()).find((c) => c.name.includes("kit_admin_session"));
			assert.ok(cookie?.httpOnly && cookie.sameSite === "Lax");
			assert.ok(!new URL(page.url()).hash.includes("code="));
			assert.equal(
				await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith("kit_admin_token"))),
				false,
			);
			await page.reload();
			await expect(logout).toBeVisible({ timeout: 15000 });
			assert.ok(trace.filter((t) => t === "/api/admin/identity 200").length >= 2);
			await logout.click();
			await expect(form).toBeVisible();
			assert.ok(!(await page.context().cookies()).some((c) => c.name === cookie.name));
			process.stdout.write(`通过管理登录、Cookie 恢复和撤销 ${mode || "password"}\n`);
		}
	} catch (e) {
		console.error(trace);
		throw e;
	}
} finally {
	await browser?.close();
	if (server && server.exitCode === null && server.signalCode === null) {
		const done = once(server, "exit");
		server.kill();
		await done;
	}
	await realm?.stop();
	await site?.close();
	await rm(dir, { recursive: true, force: true });
}
