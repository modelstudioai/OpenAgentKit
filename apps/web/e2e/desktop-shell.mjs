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
		KIT_MEMBER_REGISTRATION_ENABLED: String(!realm || realm.mode === "par"),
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
	async function createMember() {
		const username = `shell-${randomUUID().slice(0, 10)}`;
		const created = await fetch(`${base}/api/admin/members`, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${admin}` },
			body: JSON.stringify({ username, display_name: username, password_mode: "auto" }),
		});
		assert.equal(created.status, 201);
		const data = (await created.json()).data;
		return { username, password: data.initial_password, memberId: data.member.member_id };
	}
	const original = await createMember();
	const { username, password } = original;
	let credentials = original;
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
	const enterprise = main.getByRole("button", { name: /企业登录|Enterprise SSO/ });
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
	const signup = main.getByRole("button", { name: /^(注册|Sign up)$/ });
	if (!realm) {
		const before = main.url();
		await signup.click();
		await expect(main.locator('input[name="confirm_password"]')).toBeVisible();
		await main.getByRole("button", { name: /返回登录|Back to sign in/ }).click();
		assert.equal(main.url(), before);
		assert.equal(app.windows().length, 1);
		await expect(main.locator("#login-password")).toHaveValue("");
	} else await expect(signup).toHaveCount(0);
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
	// 通过来源区分独立的关闭按钮和认证页，不能依赖 WebContents 的创建顺序。
	async function loginPage(prefix) {
		const find = () =>
			app
				.context()
				.pages()
				.find((page) => page.url().startsWith(prefix));
		await expect.poll(() => !!find(), { timeout: 15000 }).toBe(true);
		return find();
	}
	async function cancelControl() {
		const control = await loginPage("data:text/html");
		const button = control.getByRole("button", { name: /^(取消登录|Cancel sign-in)$/ });
		await expect(button).toBeVisible();
		await expect(button).toBeInViewport();
		await expect(button.locator("svg")).toBeVisible();
		await expect(control.locator("body")).toHaveText("");
		assert.equal(await control.evaluate(() => typeof window.kitDesktop), "undefined");
		return button;
	}
	async function checkLoginLayout(content) {
		const { auth, close, width, height } = await app.evaluate(({ BrowserWindow }) => {
			const modal = BrowserWindow.getAllWindows().find((win) => win.isModal());
			const [auth, close] = modal.contentView.children;
			const { width, height } = modal.contentView.getBounds();
			return { auth: auth.getBounds(), close: close.getBounds(), width, height };
		});
		assert.deepEqual(auth, { x: 0, y: 0, width, height });
		assert.ok(close.width >= 36 && close.height >= 36 && close.width === close.height);
		const gap = width - close.x - close.width;
		assert.ok(gap >= 0 && gap <= 32 && close.y >= 0 && close.y <= 24);
		const box = await content.boundingBox();
		assert.ok(box && (box.x + box.width <= close.x || box.y >= close.y + close.height), "关闭按钮遮挡认证内容");
	}
	async function checkCancelled(button) {
		await expect.poll(() => app.context().pages().length).toBe(1);
		await expect(button).toBeEnabled();
		assert.deepEqual(
			await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isEnabled())),
			[true],
		);
	}
	// CDP 键盘事件可绕开 before-input-event，向当前聚焦的原生 WebContents 发送按键。
	async function pressNative(key, onClose = false) {
		await app.evaluate(
			({ BrowserWindow, webContents }, { keyCode, onClose }) => {
				const modal = BrowserWindow.getAllWindows().find((win) => win.isModal());
				const focused = modal.contentView.children[onClose ? 1 : 0].webContents;
				if (focused !== webContents.getFocusedWebContents()) throw new Error("登录窗口焦点不符");
				focused.sendInputEvent({ type: "keyDown", keyCode });
				if (keyCode === "Enter" && !focused.isDestroyed()) focused.sendInputEvent({ type: "char", keyCode: "\r" });
				if (!focused.isDestroyed()) focused.sendInputEvent({ type: "keyUp", keyCode });
			},
			{ keyCode: key, onClose },
		);
	}
	async function cancelWhileLoading() {
		const startUrl = `${base}/?desktop-sso=1`;
		const held = Promise.withResolvers();
		let intercepted = false;
		await app.context().route(
			startUrl,
			async (route) => {
				intercepted = true;
				await held.promise;
				await route.abort().catch(() => undefined);
			},
			{ times: 1 },
		);
		try {
			await enterprise.click();
			await expect.poll(() => intercepted).toBe(true);
			const button = await cancelControl();
			await expect
				.poll(() =>
					app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isModal() && w.isVisible())),
				)
				.toBe(true);
			await button.click();
			await checkCancelled(enterprise);
		} finally {
			held.resolve();
		}
		process.stdout.write("通过 站点首个请求未返回时可见并可直接取消\n");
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
		if (realm.mode === "public") await cancelWhileLoading();
		await enterprise.evaluate((button) => {
			button.click();
			button.click();
		});
		const login = await loginPage(realm.env.KIT_OIDC_ISSUER);
		await expect(login.locator("#kc-login")).toBeVisible({ timeout: 15000 });
		const cancel = await cancelControl();
		await checkLoginLayout(login.locator("#kc-form-login"));
		const normal = await cancel.evaluate((button) => getComputedStyle(button).backgroundColor);
		await cancel.hover();
		await expect(cancel).not.toHaveCSS("background-color", normal);
		assert.deepEqual(
			await app.evaluate(({ BrowserWindow }) => {
				const child = BrowserWindow.getAllWindows().find((win) => win.getParentWindow());
				const parent = child.getParentWindow();
				const [auth] = child.contentView.children;
				// macOS 原生模态窗附在标题栏下方，居中基准是主窗内容区。
				const area = process.platform === "darwin" ? parent.getContentBounds() : parent.getBounds();
				const bounds = child.getBounds();
				const centered =
					Math.abs(bounds.x + bounds.width / 2 - (area.x + area.width / 2)) <= 1 &&
					Math.abs(bounds.y + bounds.height / 2 - (area.y + area.height / 2)) <= 1;
				return [
					BrowserWindow.getAllWindows().length,
					child.isModal(),
					auth.webContents.session === parent.webContents.session,
					centered,
				];
			}),
			[2, true, true, true],
		);
		const field = login.locator(realm.mode === "public" ? "#username" : "#password");
		await field.click();
		await expect(field).toBeFocused();
		await pressNative("Escape");
		await checkCancelled(enterprise);
		const cancelled = main.locator("form").getByRole("alert");
		await expect(cancelled.locator("svg")).toBeVisible();
		await expect(cancelled.locator("strong, button")).toHaveCount(0);
		await expect(cancelled).not.toContainText(/用户名或密码错误|Incorrect username or password/);
		await enterprise.click();
		const again = await loginPage(realm.env.KIT_OIDC_ISSUER);
		if (realm.mode === "public") {
			const width = await app.evaluate(({ BrowserWindow }) => {
				const modal = BrowserWindow.getAllWindows().find((win) => win.isModal());
				modal.setSize(modal.getMinimumSize()[0], 480);
				return modal.contentView.getBounds().width;
			});
			await expect.poll(() => again.evaluate(() => window.innerWidth)).toBe(width);
			await checkLoginLayout(again.locator("#kc-form-login"));
		}
		await again.locator("#password").click();
		await expect(again.locator("#password")).toBeFocused();
		const close = await cancelControl();
		if (realm.mode === "confidential") {
			await pressNative("F6");
			await expect(close).toBeFocused();
			await expect(close).not.toHaveCSS("outline-style", "none");
			await pressNative("Enter", true);
		} else await close.click();
		await checkCancelled(enterprise);
		assert.equal(await main.evaluate(() => performance.timeOrigin), initialDocument);
		await expect(main.getByTestId("sidebar-user-trigger")).toHaveCount(0);
		process.stdout.write("通过 输入框聚焦时 Esc、右上角关闭按钮、仅关闭子窗和重新发起登录\n");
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
		const next = await loginPage(realm.env.KIT_OIDC_ISSUER);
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
		const dialog = main.getByRole("dialog");
		if (realm.mode !== "par") {
			await expect(dialog).toBeVisible({ timeout: 15000 });
			await expect.poll(() => app.windows().length).toBe(1);
			await expect(dialog).toHaveAccessibleName(/欢迎使用 OpenAgentKit|Welcome to OpenAgentKit/);
			await expect(dialog).not.toContainText(/您好|tester|Kit Tester|example.test/i);
			await expect(dialog.locator("input, img")).toHaveCount(0);
			await expect(dialog.getByRole("button")).toHaveCount(3);
			await expect(dialog.getByRole("button", { name: /直接进入|Continue directly/ })).toBeVisible();
			await expect(dialog).toContainText(/后续无法与其他已有账号合并|can’t be merged/);
			await expect(dialog.getByRole("button", { name: /^(跳过|Skip)$/ })).toHaveCount(0);
			assert.ok(!seen.some(([, path]) => path.endsWith("/oidc/onboarding")));
			if (realm.mode === "public") await main.keyboard.press("Escape");
			else await dialog.getByRole("button", { name: /^(取消|Cancel)$/ }).click();
			await expect(enterprise).toBeEnabled();
			await enterprise.click();
			await authorize(await loginPage(realm.env.KIT_OIDC_ISSUER));
			await expect(dialog).toBeVisible({ timeout: 15000 });
			await expect.poll(() => app.windows().length).toBe(1);
			process.stdout.write("通过 子窗移交主窗、首次未选不建号、取消并重新授权\n");
		}
		if (realm.mode === "public") {
			await dialog.getByRole("button", { name: /关联已有账号|Link an existing account/ }).click();
			await dialog.getByRole("button", { name: /^返回$|^Back$/ }).click();
			await dialog.getByRole("button", { name: /关联已有账号|Link an existing account/ }).click();
			await dialog.locator('input[name="username"]').fill(username);
			await dialog.locator('input[name="password"]').fill(password);
			await dialog.locator('button[type="submit"]').click();
		} else if (realm.mode === "confidential") {
			const first = main.waitForResponse("**/api/kit/auth/oidc/onboarding");
			await dialog.getByRole("button", { name: /直接进入|Continue directly/ }).evaluate((button) => {
				button.click();
				button.click();
			});
			const created = await first;
			assert.ok(created.ok());
			const input = created.request().postDataJSON();
			assert.equal(input.action, "enter");
			assert.deepEqual(Object.keys(input).sort(), ["action", "state"]);
			const { member } = (await created.json()).data;
			const createdId = member.member_id;
			assert.ok(createdId && !member.has_password && member.oidc_bound);
			await expect(main.getByTestId("sidebar-new-chat")).toBeVisible();
			assert.equal(seen.filter(([, path]) => path.endsWith("/oidc/onboarding")).length, 1);
			await main.getByTestId("sidebar-user-trigger").hover();
			await main.getByRole("menuitem", { name: /账号与安全|Account and security/ }).click();
			await expect(dialog).not.toContainText(/修改密码|Change password|关联企业账号|Link enterprise account/);
			await expect(dialog).not.toContainText(member.username);
			await dialog.getByRole("button", { name: /设置账号密码|Set username and password/ }).click();
			const account = dialog.locator('input[name="username"]');
			await expect(account).toBeEmpty();
			const secret = `Pw!${randomUUID().slice(0, 12)}9`;
			async function setPassword(name) {
				await account.fill(name);
				await dialog.locator('input[name="password"]').fill(secret);
				await dialog.locator('input[name="confirm_password"]').fill(secret);
				const updated = main.waitForResponse("**/api/kit/auth/password");
				await dialog.locator('button[type="submit"]').click();
				return await updated;
			}
			assert.equal((await setPassword(username)).status(), 409);
			await expect(dialog.getByRole("alert")).toContainText(/更换用户名|Choose another/);
			const updated = await setPassword("shell-new");
			assert.ok(updated.ok());
			const savedMember = (await updated.json()).data.member;
			assert.equal(savedMember.member_id, createdId);
			assert.equal(savedMember.username, "shell-new");
			assert.equal(savedMember.has_password, true);
			credentials = { username: "shell-new", password: secret, memberId: createdId };
			await expect(dialog).toHaveCount(0);
			await main.getByTestId("sidebar-user-trigger").hover();
			await main.getByRole("menuitem", { name: /账号与安全|Account and security/ }).click();
			await expect(dialog).toContainText("shell-new");
			await expect(dialog.getByRole("button", { name: /修改密码|Change password/ })).toBeVisible();
			await main.keyboard.press("Escape");
			await expect(dialog).toHaveCount(0);
			// 已绑定员工重登，主窗第一次复核时网络中断。焦点和刷新都不能替代交接。
			const logout = main.waitForResponse("**/api/kit/auth/logout");
			await main.getByTestId("sidebar-user-trigger").hover();
			await main.getByRole("menuitem", { name: /退出登录|Sign out/ }).click();
			await logout;
			seen.length = 0;
			await enterprise.click();
			await main.route("**/api/kit/auth/me", (route) => route.abort("failed"), { times: 1 });
			await authorize(await loginPage(realm.env.KIT_OIDC_ISSUER));
			await expect.poll(() => app.windows().length).toBe(1);
			await expect(enterprise).toBeEnabled({ timeout: 12000 });
			await main.evaluate(() => window.dispatchEvent(new Event("focus")));
			await main.reload();
			await expect(enterprise).toBeEnabled();
			assert.ok(!seen.some(([, path]) => path.startsWith("/api/kit/") && !path.includes("/auth/")));
			seen.length = 0;
			initialDocument = await main.evaluate(() => performance.timeOrigin);
			await enterprise.click();
			const recovered = main.waitForResponse(
				(r) => r.status() === 200 && new URL(r.url()).pathname === "/api/kit/auth/me",
			);
			await authorize(await loginPage(realm.env.KIT_OIDC_ISSUER));
			assert.equal((await (await recovered).json()).data.member.member_id, createdId);
			process.stdout.write("通过 直接进入防重复、补设账号密码重名拒绝、同 ID 重登与交接断网恢复\n");
		}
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
	if (realm && realm.mode !== "public") assert.ok(ok("login") >= 0 && ok("main") > ok("login"));
	if (realm?.mode === "par") assert.ok(!seen.some(([, path]) => path.endsWith("/oidc/onboarding")));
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
	if (realm && realm.mode !== "par") {
		const currentId = () =>
			restored.evaluate(async () => {
				const r = await fetch("/api/kit/auth/me", { headers: { "X-Kit-Session": "cookie" } });
				return (await r.json()).data.member.member_id;
			});
		assert.equal(await currentId(), credentials.memberId);
		await restored.getByTestId("sidebar-user-trigger").hover();
		await restored.getByRole("menuitem", { name: /退出登录|Sign out/ }).click();
		await passwordLogin(restored, credentials.username, credentials.password);
		await expect(restored.getByTestId("sidebar-user-trigger")).toBeVisible();
		assert.equal(await currentId(), credentials.memberId);
		process.stdout.write("通过 企业登录与密码登录返回同一成员 ID\n");
	}
	async function lockWorkspace() {
		await app.evaluate(async ({ BrowserWindow }) => {
			await BrowserWindow.getAllWindows()[0].webContents.session.clearStorageData({ storages: ["cookies"] });
		});
		await restored.evaluate(() => window.dispatchEvent(new Event("focus")));
		await expect(restored.locator("dialog:modal")).toBeVisible();
		await expect(restored.getByRole("button", { name: /^(注册|Sign up)$/ })).toHaveCount(0);
	}
	if (realm?.mode === "par") {
		const draft = restored.getByRole("combobox", { name: /消息输入|Message input/ });
		await draft.fill("PAR draft");
		await lockWorkspace();
		await expect(draft).toBeHidden();
		await expect(restored.locator("#login-password")).toHaveCount(0);
		const renew = restored.getByRole("button", { name: /企业登录|Enterprise SSO/ });
		await renew.click();
		const interrupted = await loginPage(realm.env.KIT_OIDC_ISSUER);
		await interrupted.locator("#password").click();
		await (await cancelControl()).click();
		await checkCancelled(renew);
		await expect(restored.locator("dialog:modal")).toBeVisible();
		await expect(draft).toBeHidden();
		await renew.click();
		await authorize(await loginPage(realm.env.KIT_OIDC_ISSUER));
		await expect(draft).toBeVisible({ timeout: 12000 });
		await expect(draft).toHaveText("PAR draft");
		assert.equal(app.windows().length, 1);
		process.stdout.write("通过 过期取消仍锁屏，PAR 同人重新授权后恢复原草稿\n");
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
		await expect(restored.getByRole("button", { name: /企业登录|Enterprise SSO/ })).toHaveCount(0);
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
