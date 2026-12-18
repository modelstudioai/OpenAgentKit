import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { ADMIN_TOKEN, mockAdminIdentityUnavailable, openConsoleNavigation, submitConsoleLogin } from "./helpers.ts";

test.use({ launchOptions: { ignoreDefaultArgs: ["--disable-back-forward-cache"] } });

test.describe("管理员企业登录", () => {
	test("启动期间防重，失败和浏览器后退后均可重试", { tag: "@desktop" }, async ({ page, baseURL }) => {
		const consoleUrl = new URL("http://localhost:5184/");
		const authorization = "http://127.0.0.1:18180/authorize";
		await page.route("**/api/config", async (route) => {
			const response = await route.fetch();
			const { data } = await response.json();
			data.auth.oidc.clientType = "confidential";
			data.adminAuth = { mode: "oidc", redirectUri: consoleUrl.href };
			data.login.admin.oidcLogin = true;
			await route.fulfill({ response, json: { data } });
		});
		const first = Promise.withResolvers<void>();
		let attempts = 0;
		await page.route("**/api/admin/auth/oidc/start", async (route) => {
			if (++attempts === 1) {
				await first.promise;
				await route.fulfill({ status: 500, json: {} });
				return;
			}
			await route.fulfill({ json: { data: { authorization_url: authorization, state: "test-state" } } });
		});
		await page.route(authorization, (route) => route.fulfill({ contentType: "text/html", body: "授权页" }));
		await page.addInitScript(() => {
			window.addEventListener("pageshow", (event) => {
				document.documentElement.dataset.restored = String(event.persisted);
			});
		});
		consoleUrl.searchParams.set("api", baseURL!);
		await page.goto(consoleUrl.href);
		const sso = page.getByRole("button", { name: "企业登录" });
		const username = page.locator('input[name="username"]');
		await sso.click();
		await expect(sso).toBeDisabled();
		await expect(username).toBeDisabled();
		await sso.evaluate((button: HTMLButtonElement) => button.click());
		await expect.poll(() => attempts).toBe(1);
		first.resolve();
		await expect(sso).toBeEnabled();
		await sso.click();
		await page.waitForURL(authorization);
		await page.goBack({ waitUntil: "commit" });
		await expect(page.locator("html")).toHaveAttribute("data-restored", "true");
		await expect(username).toBeEditable();
		await username.fill("retry");
		await expect(page.locator('input[name="password"]')).toBeEditable();
		await sso.click();
		await page.waitForURL(authorization);
		expect(attempts).toBe(3);
	});
});

async function openMembers(page: Page, api: string, token = ADMIN_TOKEN) {
	const consoleUrl = new URL("http://localhost:5184/");
	consoleUrl.searchParams.set("api", api);
	await page.goto(consoleUrl.href);
	await submitConsoleLogin(page, token);
	await openConsoleNavigation(page);
	await page.getByTestId("members-tab").click();
	await expect(page.getByRole("dialog", { name: "管理端导航菜单", exact: true })).toBeHidden();
}

async function seedBoundMember(request: APIRequestContext) {
	const username = `linked-${randomUUID().slice(0, 8)}`;
	const displayName = `企业员工 ${randomUUID().slice(0, 8)}`;
	const response = await request.post("/api/admin/members", {
		headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
		data: {
			username,
			display_name: displayName,
			password_mode: "auto",
			oidc_binding: { sub: randomUUID() },
		},
	});
	expect(response.status()).toBe(201);
	return { username, displayName, memberId: (await response.json()).data.member.member_id as string };
}

test("成员管理仅创建 Kit 账号，可直接打开 Keycloak、查看和解除本地绑定", { tag: "@desktop" }, async ({
	page,
	request,
	baseURL,
}) => {
	const username = `console-${randomUUID().slice(0, 8)}`;
	const displayName = `成员 ${username}`;
	const config = await (await request.get("/api/config")).json();
	const { oidc, mode } = config.data.auth;
	const linked = await seedBoundMember(request);
	const bindingRequests: { method: string; path: string }[] = [];
	page.on("request", (r) => {
		const path = new URL(r.url()).pathname;
		if (/^\/api\/admin\/members\/[^/]+\/oidc-binding$/.test(path) && r.method() !== "OPTIONS")
			bindingRequests.push({ method: r.method(), path });
	});
	await openMembers(page, baseURL!);
	await page.getByRole("button", { name: "创建用户", exact: true }).first().click();

	const adminLink = page.getByRole("link", { name: oidc.adminUsersUrl, exact: true });
	await expect(adminLink).toHaveAttribute("href", oidc.adminUsersUrl);
	await expect(page.getByRole("textbox", { name: /Keycloak|subject/i })).toHaveCount(0);
	if (mode === "oidc")
		await expect(
			page.getByText(
				/员工首次企业登录.*直接进入独立账号.*关联.*独立账号无法合并.*关闭员工密码登录时自动创建无密码账号/,
			),
		).toBeVisible();
	await page.getByRole("textbox", { name: "用户名", exact: true }).fill(username);
	await page.getByRole("textbox", { name: "显示名", exact: true }).fill(displayName);
	const created = page.waitForResponse(
		(r) => new URL(r.url()).pathname === "/api/admin/members" && r.request().method() === "POST",
	);
	await page.getByRole("button", { name: "立即创建", exact: true }).click();
	const result = await created;
	expect(result.status()).toBe(201);
	expect(result.request().postDataJSON()).not.toHaveProperty("oidc_binding");
	await expect(page.getByRole("heading", { name: "用户创建成功" })).toBeVisible();
	if (mode === "oidc")
		await expect(
			page.getByText(
				/员工首次企业登录.*直接进入独立账号.*关联.*独立账号无法合并.*关闭员工密码登录时自动创建无密码账号/,
			),
		).toBeVisible();
	await page.getByRole("button", { name: "返回成员列表", exact: true }).click();

	const row = page.getByRole("row", { name: new RegExp(username) });
	await expect(page.getByRole("columnheader", { name: "绑定状态", exact: true })).toBeVisible();
	await expect(row.getByRole("cell", { name: "未绑定", exact: true })).toBeVisible();
	await expect(row.getByRole("button", { name: "解除绑定", exact: true })).toHaveCount(0);
	const external = row.getByRole("link", { name: "企业登录详情", exact: true });
	await expect(external).toHaveAttribute("href", oidc.adminUsersUrl);
	// 浏览器实际打开目标地址，只替代 Keycloak 管理站点的页面内容。
	const target = new URL(oidc.adminUsersUrl);
	await page.context().route(
		(url) => url.origin === target.origin && url.pathname === target.pathname,
		(route) => route.fulfill({ contentType: "text/html", body: "<title>Keycloak</title>" }),
	);
	const [popup] = await Promise.all([page.waitForEvent("popup"), external.click()]);
	await expect(popup).toHaveURL(oidc.adminUsersUrl);
	await popup.close();
	await expect(row.getByRole("button", { name: "企业绑定", exact: true })).toHaveCount(0);
	await expect(page.getByRole("dialog")).toHaveCount(0);
	const boundRow = page.getByRole("row", { name: new RegExp(linked.username) });
	await expect(boundRow.getByRole("cell", { name: "已绑定", exact: true })).toBeVisible();
	const unbind = boundRow.getByRole("button", { name: "解除绑定", exact: true });
	const dialog = page.getByRole("dialog", { name: "解除该成员的企业登录绑定？", exact: true });
	await unbind.click();
	await expect(dialog).toContainText(linked.displayName);
	await expect(dialog).toContainText(linked.username);
	await dialog.getByRole("button", { name: "取消", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(unbind).toBeVisible();
	expect(bindingRequests).toEqual([]);

	const bindingPath = `/api/admin/members/${linked.memberId}/oidc-binding`;
	await unbind.click();
	const deletion = page.waitForResponse(
		(r) => new URL(r.url()).pathname === bindingPath && r.request().method() === "DELETE",
	);
	const refreshed = page.waitForResponse(
		(r) => new URL(r.url()).pathname === "/api/admin/members" && r.request().method() === "GET",
	);
	await dialog.getByRole("button", { name: "解除绑定", exact: true }).click();
	expect((await deletion).status()).toBe(204);
	expect((await refreshed).ok()).toBe(true);
	await expect(dialog).toHaveCount(0);
	await expect(boundRow.getByRole("cell", { name: "未绑定", exact: true })).toBeVisible();
	await expect(unbind).toHaveCount(0);
	expect(bindingRequests).toEqual([{ path: bindingPath, method: "DELETE" }]);
});

test("企业配置省略管理地址时仍可查看已有 Kit 绑定", { tag: "@desktop" }, async ({ page, request, baseURL }) => {
	const linked = await seedBoundMember(request);
	// 兼容公开配置未提供可选管理地址的部署；成员和绑定查询继续使用真实 API。
	await page.route("**/api/config", async (route) => {
		const response = await route.fetch();
		const body = await response.json();
		delete body.data.auth.oidc.adminUsersUrl;
		await route.fulfill({ response, json: body });
	});
	await openMembers(page, baseURL!);
	const row = page.getByRole("row", { name: new RegExp(linked.username) });
	await expect(row.getByRole("link", { name: "企业登录详情" })).toHaveCount(0);
	await expect(row.getByRole("cell", { name: "已绑定", exact: true })).toBeVisible();
	await expect(row.getByRole("button", { name: "解除绑定", exact: true })).toBeEnabled();
});

test("身份未确认时保留绑定状态和 Keycloak 链接并隐藏解绑入口", { tag: "@desktop" }, async ({
	page,
	request,
	baseURL,
}) => {
	const linked = await seedBoundMember(request);
	await mockAdminIdentityUnavailable(page);
	await openMembers(page, baseURL!);
	const row = page.getByRole("row", { name: new RegExp(linked.username) });
	await expect(row.getByRole("cell", { name: "已绑定", exact: true })).toBeVisible();
	await expect(row.getByRole("link", { name: "企业登录详情", exact: true })).toBeVisible();
	await expect(row.getByRole("button", { name: "解除绑定", exact: true })).toHaveCount(0);
});

test("手机横向滚动可读完整绑定状态，并能打开对应成员的解绑确认", { tag: "@mobile" }, async ({
	page,
	request,
	baseURL,
}) => {
	const linked = await seedBoundMember(request);
	await openMembers(page, baseURL!);
	const row = page.getByRole("row", { name: new RegExp(linked.username) });
	const status = row.getByRole("cell", { name: "已绑定", exact: true });
	await status.scrollIntoViewIfNeeded();
	// 横向滚动后，验证文本左右两端都能命中本格，防止固定列覆盖仍通过 toBeVisible。
	const readable = await status.evaluate((cell) => {
		const text = document.createRange();
		text.selectNodeContents(cell);
		const { left, right, top, height } = text.getBoundingClientRect();
		return [left + 1, right - 1].every((x) => cell.contains(document.elementFromPoint(x, top + height / 2)));
	});
	expect(readable).toBe(true);
	await row.getByRole("button", { name: "解除绑定", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "解除该成员的企业登录绑定？" });
	await expect(dialog).toContainText(linked.displayName);
	await dialog.getByRole("button", { name: "取消", exact: true }).click();
	await expect(dialog).toHaveCount(0);
});
