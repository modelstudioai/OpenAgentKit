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
import { _electron, expect, request } from "@playwright/test";
import { startRealm } from "./desktop-realm.mjs";
import { seedListedAgent, submitVisiblePassword } from "./helpers.ts";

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
		KIT_MEMBER_PASSWORD_LOGIN_ENABLED: String(realm?.mode !== "par"),
		ADMIN_TOKEN: admin,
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
	async function createMember() {
		const username = `shell-${randomUUID().slice(0, 10)}`;
		const created = await fetch(`${base}/api/admin/members`, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${admin}` },
			body: JSON.stringify({ username, display_name: username, password_mode: "auto", auth_type: "local" }),
		});
		assert.equal(created.status, 201);
		return { username, password: (await created.json()).data.initial_password };
	}
	const { username, password } = await createMember();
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
	await expect(main.locator("#member-login-heading")).toBeVisible({ timeout: 15000 });
	assert.equal(app.windows().length, 1);
	const enterprise = main.getByRole("button", { name: /企业登录|Single sign-on/ });
	assert.equal(await enterprise.count(), realm ? 1 : 0);
	assert.equal(await main.locator("#login-password").count(), realm?.mode === "par" ? 0 : 1);
	// 与 Web 共用表单。单入口始终是主按钮，双入口时密码在前，企业登录为描边按钮。
	const fields = main.locator('form[aria-labelledby="member-login-heading"] fieldset');
	const primary = realm?.mode === "par" ? enterprise : fields.locator('button[type="submit"]');
	await expect(primary).toHaveCSS("background-color", "rgb(23, 23, 23)");
	if (realm?.mode === "par") await expect(fields.getByRole("button")).toHaveCount(1);
	if (realm && realm.mode !== "par") {
		const order = await fields.locator("input, button").evaluateAll((nodes) => nodes.map((node) => node.type));
		assert.deepEqual(order, ["text", "password", "button", "submit", "button"]);
		await expect(fields.getByText(/^(或|or)$/)).toHaveCount(0);
		await expect(enterprise).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
		await expect(enterprise).toHaveCSS("border-top-width", "1px");
	}
	assert.equal(await main.evaluate(() => window.kitDesktop.role), "main");
	assert.equal(await main.evaluate(() => typeof window.kitDesktop.complete), "undefined");
	const seen = [];
	app.context().on("response", (res) => {
		const path = new URL(res.url()).pathname;
		if (path.startsWith("/api/")) seen.push([res.frame().page() === main ? "main" : "login", path, res.status()]);
	});
	async function passwordLogin(page, name, secret) {
		await page.locator("#login-username").fill(name);
		await page.locator("#login-password").fill(secret);
		await page.locator('form[aria-labelledby="member-login-heading"] button[type="submit"]').click();
	}
	async function authorize(page) {
		// 同一 Realm 已选定用户时，Keycloak 可能直接要求重新验证该用户的密码。
		await page.locator("#password").waitFor({ timeout: 15000 });
		const field = page.locator("#username");
		if (await field.isVisible()) await field.fill(realm.username);
		await page.locator("#password").fill(realm.password);
		await page.locator("#kc-login").click();
	}
	let initialDocument = await main.evaluate(() => performance.timeOrigin);
	if (!realm || realm.mode === "public") {
		const denied = main.waitForResponse((r) => new URL(r.url()).pathname === "/api/kit/auth/login");
		await main.locator("#login-username").fill(username);
		await submitVisiblePassword(main, (await main.locator("html").getAttribute("lang")) === "en" ? "en" : "zh-CN");
		assert.equal((await denied).status(), 401);
		const alert = main.locator("form").getByRole("alert");
		await expect(alert).toHaveText(/^(用户名或密码错误|Incorrect username or password)$/);
		await expect(alert.locator("svg")).toBeVisible();
		await expect(alert.locator("strong, button")).toHaveCount(0);
		await expect(main.getByRole("button", { name: /^(重试|Retry)$/ })).toHaveCount(0);
		await expect(main.locator("#login-username")).toHaveValue(username);
		await expect(main.locator("#login-username")).toBeEditable();
		await expect(main.locator("#login-password")).toHaveValue("");
		await expect(main.locator("#login-password")).toBeEditable();
		assert.equal(app.windows().length, 1);
		assert.equal(await main.evaluate(() => performance.timeOrigin), initialDocument);
		assert.equal(seen.filter(([, path]) => path === "/api/kit/auth/login").length, 1);
	}
	if (realm) {
		await enterprise.evaluate((button) => {
			button.click();
			button.click();
		});
		await expect.poll(() => app.windows().length).toBe(2);
		const login = app.windows().find((page) => page !== main);
		await expect(login.locator("#kc-login")).toBeVisible({ timeout: 15000 });
		assert.deepEqual(
			await app.evaluate(({ BrowserWindow }) => {
				const child = BrowserWindow.getAllWindows().find((win) => win.getParentWindow());
				const parent = child.getParentWindow();
				// macOS 原生模态窗附在标题栏下方，居中基准是主窗内容区。
				const area = process.platform === "darwin" ? parent.getContentBounds() : parent.getBounds();
				const bounds = child.getBounds();
				const centered =
					Math.abs(bounds.x + bounds.width / 2 - (area.x + area.width / 2)) <= 1 &&
					Math.abs(bounds.y + bounds.height / 2 - (area.y + area.height / 2)) <= 1;
				return [child.isModal(), child.webContents.session === parent.webContents.session, centered];
			}),
			[true, true, true],
		);
		// CDP 的键盘事件可绕开 Electron 原生 before-input-event，在真实 WebContents 上发送 Esc。
		await app.evaluate(({ BrowserWindow }) => {
			const child = BrowserWindow.getAllWindows().find((win) => win.getParentWindow());
			child.focus();
			child.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
		});
		await expect.poll(() => app.windows().length).toBe(1);
		await expect(enterprise).toBeEnabled();
		const cancelled = main.locator("form").getByRole("alert");
		await expect(cancelled.locator("svg")).toBeVisible();
		await expect(cancelled.locator("strong, button")).toHaveCount(0);
		await expect(cancelled).not.toContainText(/用户名或密码错误|Incorrect username or password/);
		if (realm.mode === "public") {
			// 只压缩本次隔离进程的交接期限，执行生产超时回调后再正常重试。
			await app.evaluate(() => {
				const original = globalThis.setTimeout;
				globalThis.setTimeout = (callback, delay, ...args) => {
					if (delay !== 600000) return original(callback, delay, ...args);
					globalThis.setTimeout = original;
					return original(callback, 500, ...args);
				};
			});
			const opened = app.waitForEvent("window");
			await enterprise.click();
			await opened;
			await expect(enterprise).toBeEnabled();
			assert.equal(app.windows().length, 1);
			await expect(main.getByTestId("sidebar-user-trigger")).toHaveCount(0);
		}
		// Keycloak 可在登录表单呈现前重定向并去掉 PAR 引用，校验首个导航请求。
		const started = app.context().waitForEvent("request", {
			predicate: (request) =>
				request.isNavigationRequest() && new URL(request.url()).pathname.endsWith("/protocol/openid-connect/auth"),
			timeout: 15000,
		});
		await enterprise.click();
		const authorization = new URL((await started).url());
		const next = app.windows().find((page) => page !== main);
		assert.equal(authorization.searchParams.has("request_uri"), realm.mode === "par");
		assert.equal(authorization.searchParams.has("redirect_uri"), realm.mode !== "par");
		if (realm.mode !== "par") {
			assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
			assert.ok(authorization.searchParams.get("code_challenge"));
			assert.equal(authorization.searchParams.get("redirect_uri"), `${base}/`);
		}
		await next.locator("#username").waitFor({ timeout: 15000 });
		assert.equal(await next.evaluate(() => typeof window.kitDesktop), "undefined");
		assert.equal(await next.evaluate(() => typeof window.__OPENAGENTPACK_KIT__), "undefined");
		await authorize(next);
		const skip = next.getByRole("button", { name: /^跳过$|^Skip$/ });
		await skip.waitFor({ timeout: 15000 });
		if (realm.mode === "public") {
			await next.locator('input[name="username"]').fill(username);
			await next.locator('input[name="password"]').fill(password);
			await next.locator('button[type="submit"]').click();
		} else if (realm.mode === "confidential") {
			// 模拟服务端已签发 Cookie，主窗第一次复核时网络中断。焦点和刷新都不能替代交接。
			const memberId = async (page) => {
				const response = await page.waitForResponse(
					(r) => r.status() === 200 && new URL(r.url()).pathname === "/api/kit/auth/me",
				);
				return (await response.json()).data.member.member_id;
			};
			const first = memberId(next);
			await main.route("**/api/kit/auth/me", (route) => route.abort("failed"), { times: 1 });
			await skip.click();
			const createdId = await first;
			assert.ok(createdId);
			await expect(enterprise).toBeEnabled({ timeout: 12000 });
			await expect.poll(() => app.windows().length).toBe(1);
			await main.evaluate(() => window.dispatchEvent(new Event("focus")));
			await main.reload();
			await expect(enterprise).toBeEnabled();
			assert.ok(!seen.some(([, path]) => path.startsWith("/api/kit/") && !path.includes("/auth/")));
			seen.length = 0;
			initialDocument = await main.evaluate(() => performance.timeOrigin);
			const reopened = app.waitForEvent("window");
			await enterprise.click();
			const recovered = memberId(main);
			await authorize(await reopened);
			assert.equal(await recovered, createdId);
			process.stdout.write("通过 交接断网后刷新仍需显式重新登录\n");
		} else await skip.click();
	} else {
		await main.locator("#login-password").fill(password);
		await main.locator("#login-password").press("Enter");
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
	assert.ok(ok("main") >= 0);
	if (realm) assert.ok(ok("login") >= 0 && ok("main") > ok("login"));
	assert.equal(await main.evaluate(() => performance.timeOrigin), initialDocument);
	assert.ok(!seen.some(([w, path]) => w === "login" && path.startsWith("/api/kit/") && !path.includes("/auth/")));
	const saved = await app.evaluate(async ({ BrowserWindow }) => {
		const cookies = await BrowserWindow.getAllWindows()[0].webContents.session.cookies.get({});
		return cookies.some((c) => c.httpOnly && c.path.startsWith("/api"));
	});
	assert.equal(saved, true);
	process.stdout.write(
		realm
			? `通过 单窗启动、SSO 模态取消重开、HttpOnly Cookie 与两窗身份回读 ${realm.mode}\n`
			: "通过 单窗启动、原页密码失败和成功、HttpOnly Cookie\n",
	);
	await app.close();
	app = await launch();
	const restored = await app.firstWindow();
	await expect.poll(() => restored.evaluate(() => !!window.kitDesktop), { timeout: 10000 }).toBe(true);
	await expect(restored.getByTestId("sidebar-user-trigger")).toBeVisible({ timeout: 10000 });
	assert.equal(app.windows().length, 1);
	process.stdout.write("通过 重启恢复原分区会话\n");
	async function lockWorkspace() {
		await app.evaluate(async ({ BrowserWindow }) => {
			await BrowserWindow.getAllWindows()[0].webContents.session.clearStorageData({ storages: ["cookies"] });
		});
		await restored.evaluate(() => window.dispatchEvent(new Event("focus")));
		await expect(restored.locator("dialog:modal")).toBeVisible();
	}
	if (realm?.mode === "par") {
		const draft = restored.getByRole("combobox", { name: /消息输入|Message input/ });
		await draft.fill("PAR draft");
		await lockWorkspace();
		await expect(draft).toBeHidden();
		await expect(restored.locator("#login-password")).toHaveCount(0);
		const opened = app.waitForEvent("window");
		await restored.getByRole("button", { name: /企业登录|Single sign-on/ }).click();
		await authorize(await opened);
		await expect(draft).toBeVisible({ timeout: 12000 });
		await expect(draft).toHaveText("PAR draft");
		assert.equal(app.windows().length, 1);
		process.stdout.write("通过 纯企业入口过期锁屏和 PAR 同人恢复\n");
	}
	if (!realm) {
		const api = await request.newContext({ baseURL: base });
		try {
			await seedListedAgent(api, "desktop-test", "Desktop test", undefined, admin);
		} finally {
			await api.dispose();
		}
		await restored.goto(`${base}/chat/desktop-test`);
		const draft = restored.getByRole("combobox", { name: /消息输入|Message input/ });
		const started = restored.waitForResponse((r) =>
			/\/api\/kit\/sessions\/[^/]+\/stream$/.test(new URL(r.url()).pathname),
		);
		await draft.fill("isolated test message");
		await restored.getByRole("button", { name: /^发送$|^Send$/ }).click();
		const stream = (await started).request();
		let streamClosed = false;
		for (const event of ["requestfailed", "requestfinished"])
			restored.on(event, (r) => {
				if (r === stream) streamClosed = true;
			});
		await expect(restored.getByText(/mock gateway 的流式回答/).first()).toBeVisible();
		const chatUrl = restored.url();
		await draft.fill("employee A draft");
		async function expire() {
			await lockWorkspace();
			await expect(draft).toBeHidden();
		}
		await expire();
		await expect.poll(() => streamClosed).toBe(true);
		await passwordLogin(restored, username, password);
		await expect(draft).toHaveText("employee A draft");
		assert.equal(restored.url(), chatUrl);
		await expire();
		const second = await createMember();
		await passwordLogin(restored, second.username, second.password);
		await expect(restored.locator("dialog:modal")).toHaveCount(0);
		await expect(restored.locator("#login-password")).toBeEnabled();
		await expect(restored.getByText("employee A draft")).toHaveCount(0);
		assert.equal(new URL(restored.url()).pathname, "/");
		await passwordLogin(restored, second.username, second.password);
		await expect(draft).toBeEmpty();
		await restored.getByTestId("sidebar-user-trigger").press("ArrowDown");
		await restored.getByRole("menuitem", { name: /退出登录|Sign out/ }).press("Enter");
		await expect(restored.locator("#login-password")).toBeEnabled();
		assert.equal(app.windows().length, 1);
		process.stdout.write("通过 会话失效遮盖、同人草稿恢复、换人回到登录页、退出与草稿隔离\n");
		await passwordLogin(restored, username, password);
		async function interruptLogout() {
			await restored.route("**/api/kit/auth/logout", (route) => route.abort("failed"), { times: 1 });
			await restored.getByTestId("sidebar-user-trigger").press("ArrowDown");
			await restored.getByRole("menuitem", { name: /退出登录|Sign out/ }).press("Enter");
			const alert = restored.locator("form").getByRole("alert");
			await expect(alert.locator("svg")).toBeVisible();
			await expect(alert.locator("strong, button")).toHaveCount(0);
			await expect(restored.locator("#login-password")).toBeEnabled();
		}
		await interruptLogout();
		const revoked = restored.waitForResponse((r) => r.url().endsWith("/api/kit/auth/logout"));
		await passwordLogin(restored, second.username, second.password);
		assert.equal((await revoked).status(), 204);
		await expect(draft).toBeEmpty();
		process.stdout.write("通过 退出断网后直接更换账号，先完成旧会话退出\n");
		await interruptLogout();
		await restored.reload();
		await expect(restored.locator("#login-password")).toBeEnabled();
		await expect(restored.getByTestId("sidebar-user-trigger")).toHaveCount(0);
		process.stdout.write("通过 退出断网后刷新不恢复旧账号\n");
		// 复用当前未启用企业登录的站点，仅覆盖公开登录开关，检查两项都禁用时的提示。
		await restored.route("**/api/config", async (route) => {
			const response = await route.fetch();
			const body = await response.json();
			body.data.auth.passwordLogin = false;
			body.data.login.member.passwordLogin = false;
			await route.fulfill({ response, json: body });
		});
		await restored.reload();
		await expect(restored.getByText(/未开放员工登录|Employee sign-in is disabled/)).toBeVisible();
		await expect(restored.locator("#login-password")).toHaveCount(0);
		await expect(restored.getByRole("button", { name: /企业登录|Single sign-on/ })).toHaveCount(0);
		assert.equal(app.windows().length, 1);
		process.stdout.write("通过 未启用登录方式时隐藏两种入口\n");
	}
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
