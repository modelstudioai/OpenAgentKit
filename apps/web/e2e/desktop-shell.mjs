/** 真实 Electron 和本地 Kit Server。先构建 web、server 和 desktop，使用独立的临时用户数据。 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { _electron, expect } from "@playwright/test";
import { startRealm } from "./desktop-realm.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const desktop = join(root, "apps/desktop");
const electron = createRequire(join(desktop, "package.json"))("electron");
const dir = await mkdtemp(join(tmpdir(), "kit-actual-shell-"));
const admin = randomUUID();
const realm = process.argv[2]
	? await startRealm(dir, process.argv[2]).catch(async (e) => {
			await rm(dir, { recursive: true, force: true });
			throw e;
		})
	: null;
const server = spawn(process.execPath, ["apps/server/dist/bin.js"], {
	cwd: root,
	env: {
		PATH: process.env.PATH,
		HOME: dir,
		KIT_ENV_FILE: "off",
		KIT_GATEWAY: "mock",
		KIT_AGENT_ACCESS_MODE: "prepare",
		KIT_SSO_ENABLED: "false",
		KIT_MACHINE_TOKENS: `desktop-e2e:${admin}`,
		KIT_DATA_DIR: join(dir, "db"),
		KIT_WEB_ROOT: join(root, "apps/web/dist"),
		PORT: "0",
		...realm?.env,
	},
});
let app;
try {
	const port = await new Promise((resolve, reject) => {
		const timeout = setTimeout(() => reject(new Error("Server 未就绪")), 20000);
		server.stderr.on("data", (chunk) => {
			const found = /http:\/\/localhost:(\d+)/.exec(String(chunk));
			if (found) {
				clearTimeout(timeout);
				resolve(found[1]);
			}
		});
		server.once("exit", (code) => {
			clearTimeout(timeout);
			reject(new Error(`Server 启动失败 ${code}`));
		});
	});
	const base = `http://localhost:${port}`;
	const username = `shell-${randomUUID().slice(0, 10)}`;
	const created = await fetch(`${base}/api/admin/members`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${admin}` },
		body: JSON.stringify({ username, display_name: username, password_mode: "auto", has_password: true }),
	});
	assert.equal(created.status, 201);
	const password = (await created.json()).data.initial_password;
	const launch = () =>
		_electron.launch({
			executablePath: electron,
			args: [`--user-data-dir=${join(dir, "profile")}`, "--lang=zh-CN", desktop],
			env: {
				...process.env,
				ELECTRON_RENDERER_URL: pathToFileURL(join(desktop, "out/renderer/index.html")).href,
				KIT_WEB_DEV_PORT: port,
			},
			timeout: 20000,
		});
	app = await launch();
	const main = await app.firstWindow();
	await expect.poll(() => app.windows().length, { timeout: 15000 }).toBe(2);
	const login = app.windows().find((page) => page !== main);
	await expect(login.locator('input[type="password"]')).toBeVisible({ timeout: 10000 });
	assert.equal(await main.evaluate(() => window.kitDesktop.role), "main");
	assert.equal(await login.evaluate(() => window.kitDesktop.role), "login");
	assert.equal(await login.evaluate(() => typeof window.kitDesktop.openLogin), "undefined");
	assert.equal(await main.evaluate(() => typeof window.kitDesktop.complete), "undefined");
	assert.equal(await login.evaluate(() => typeof window.require), "undefined");
	assert.equal(await main.locator('input[type="password"]').count(), 0);
	await login.close();
	await expect.poll(() => app.windows().length).toBe(1);
	await main.getByRole("button").first().click({ timeout: 5000 });
	await expect.poll(() => app.windows().length, { timeout: 10000 }).toBe(2);
	const next = app.windows().find((page) => page !== main);
	const seen = [];
	for (const page of [main, next])
		page.on("response", (res) => {
			const path = new URL(res.url()).pathname;
			if (path.startsWith("/api/")) seen.push([page === main ? "main" : "login", path, res.status()]);
		});
	if (realm) {
		// Keycloak 可在登录表单呈现前重定向并去掉 PAR 引用，校验首个导航请求。
		const started = next.waitForRequest(
			(request) =>
				request.isNavigationRequest() && new URL(request.url()).pathname.endsWith("/protocol/openid-connect/auth"),
			{ timeout: 15000 },
		);
		await next.getByRole("button", { name: /企业登录|Single sign-on/ }).click({ timeout: 10000 });
		const authorization = new URL((await started).url());
		assert.equal(authorization.searchParams.has("request_uri"), realm.mode === "par");
		assert.equal(authorization.searchParams.has("redirect_uri"), realm.mode !== "par");
		await next.locator("#username").waitFor({ timeout: 15000 });
		assert.equal(await next.evaluate(() => typeof window.kitDesktop), "undefined");
		assert.equal(await next.evaluate(() => typeof window.__OPENAGENTPACK_KIT__), "undefined");
		await next.locator("#username").fill(realm.username);
		await next.locator("#password").fill(realm.password);
		await next.locator("#kc-login").click();
		const skip = next.getByRole("button", { name: /^跳过$|^Skip$/ });
		await skip.waitFor({ timeout: 15000 });
		if (realm.mode === "public") {
			await next.locator('input[name="username"]').fill(username);
			await next.locator('input[name="password"]').fill(password);
			await next.locator('button[type="submit"]').click();
		} else await skip.click();
	} else {
		await next.locator("input").first().fill(username, { timeout: 10000 });
		await next.locator('input[type="password"]').fill(password);
		await next.locator('button[type="submit"]').click();
	}
	await expect.poll(() => app.windows().length, { timeout: 12000 }).toBe(1);
	await expect
		.poll(
			() => seen.some(([role, path]) => role === "main" && path.startsWith("/api/kit/") && !path.includes("/auth/")),
			{ timeout: 10000 },
		)
		.toBe(true);
	const ok = (role) =>
		seen.findIndex(([w, path, status]) => w === role && path === "/api/kit/auth/me" && status === 200);
	assert.ok(ok("login") >= 0 && ok("main") > ok("login"));
	assert.ok(!seen.some(([w, path]) => w === "login" && path.startsWith("/api/kit/") && !path.includes("/auth/")));
	const saved = await app.evaluate(async ({ BrowserWindow }) => {
		const cookies = await BrowserWindow.getAllWindows()[0].webContents.session.cookies.get({});
		return cookies.some((c) => c.httpOnly && c.path.startsWith("/api"));
	});
	assert.equal(saved, true);
	process.stdout.write(
		`通过 窗口隔离、取消重开、HttpOnly Cookie、登录窗与主窗回读、工作区挂载 ${realm?.mode ?? "password"}\n`,
	);
	await app.close();
	app = await launch();
	const restored = await app.firstWindow();
	await expect.poll(() => restored.evaluate(() => !!window.kitDesktop), { timeout: 10000 }).toBe(true);
	await expect(restored.locator("main, aside").first()).toBeVisible({ timeout: 10000 });
	await expect.poll(() => restored.locator('[role="status"]').count()).toBe(0);
	assert.equal(app.windows().length, 1);
	process.stdout.write("通过 重启恢复原分区会话\n");
} finally {
	await app?.close().catch(() => {});
	if (server.exitCode === null && server.signalCode === null) {
		const stopped = once(server, "exit");
		server.kill("SIGTERM");
		await stopped;
	}
	await realm?.stop();
	await rm(dir, { recursive: true, force: true });
}
