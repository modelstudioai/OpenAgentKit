import type { Page, Route } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { submitVisiblePassword } from "./helpers.ts";

test.use({ memberToken: async ({ page: _page }, use) => await use(undefined) });

// 模拟授权服务与 Kit HTTP，使 React、Vue 使用实际的 Keycloak 适配器和 SDK 完成回跳与重登。
async function enterpriseLoginFixture(page: Page, origin: string) {
	const issuer = `${origin}/realms/test`;
	let nonce = "";
	let token = "";
	let expiresAt = "";
	let member:
		| {
				member_id: string;
				username: string;
				display_name: string;
				auth_type: string;
				has_password?: boolean;
				oidc_bound?: boolean;
		  }
		| undefined;
	const choices: string[] = [];
	let authorizations = 0;
	let active = false;
	const sessionId = "e2e-member-session";
	await page.route(`${issuer}/protocol/openid-connect/auth?**`, async (route) => {
		authorizations++;
		const params = new URL(route.request().url()).searchParams;
		expect(params.get("prompt")).toBe("login");
		nonce = params.get("nonce")!;
		const callback = new URL(params.get("redirect_uri")!);
		expect(callback.href).toBe(`${origin}/`);
		callback.hash = new URLSearchParams({ code: "test-code", state: params.get("state")! }).toString();
		await route.fulfill({ status: 302, headers: { location: callback.href } });
	});
	await page.route(`${issuer}/protocol/openid-connect/token`, async (route) => {
		expect(new URLSearchParams(route.request().postData() ?? "").get("redirect_uri")).toBe(`${origin}/`);
		const iat = Math.floor(Date.now() / 1000);
		const exp = iat + 300;
		expiresAt = new Date(exp * 1000).toISOString();
		const claims = Buffer.from(JSON.stringify({ iat, exp, nonce, sub: "enterprise-staff" })).toString("base64url");
		token = `e30.${claims}.test`;
		await route.fulfill({ json: { token_type: "Bearer", access_token: token, id_token: token } });
	});
	const config = {
		apiBaseUrl: origin,
		auth: { mode: "oidc", passwordLogin: true, oidc: { issuer, clientId: "kit-web" } },
		branding: { productName: "OpenAgentKit" },
		protocolVersion: "3.0.0",
	};
	await page.route(`${origin}/api/config`, (route) => route.fulfill({ json: { data: config } }));
	function identity(route: Route, cookie = false) {
		if (!member) {
			const error = {
				code: "forbidden",
				message: "请完成首次企业登录",
				retryable: false,
				details: {
					reason: "oidc_onboarding_required",
					state: "flow",
					expires_at: expiresAt,
					profile: {
						subject: "enterprise-id",
						preferred_username: "new-user",
						display_name: "样例姓名",
						email: "person@example.test",
					},
				},
			};
			return route.fulfill({ status: 403, json: { error } });
		}
		const data = {
			identity: { subjectId: member.member_id, displayName: member.display_name },
			member: {
				...member,
				status: "active",
				created_at: new Date().toISOString(),
				updated_at: new Date().toISOString(),
			},
			expires_at: expiresAt,
			...(cookie ? { session_id: sessionId } : {}),
		};
		return route.fulfill({ json: { data } });
	}
	await page.route(`${origin}/api/kit/**`, (route) => {
		expect(active, "完成交换后才能发起业务请求").toBe(true);
		expect(route.request().headers()["x-kit-session-id"]).toBe(sessionId);
		expect(route.request().headers().authorization).toBeUndefined();
		const path = new URL(route.request().url()).pathname;
		if (path === "/api/kit/auth/activity") return identity(route, true);
		const data = path === "/api/kit/plaza" ? { agents: [], featured: [], popular: [], categories: [] } : [];
		return route.fulfill({ json: { data } });
	});
	await page.route(`${origin}/api/kit/auth/me`, (route) =>
		active
			? identity(route, true)
			: route.fulfill({
					status: 401,
					json: { error: { code: "unauthorized", message: "请先登录", retryable: false } },
				}),
	);
	await page.route(`${origin}/api/kit/auth/oidc/exchange`, (route) => {
		expect(route.request().headers().authorization === `Bearer ${token}`).toBe(true);
		expect(route.request().headers()["x-kit-session"]).toBe("cookie");
		active = Boolean(member);
		return identity(route, true);
	});
	await page.route(`${origin}/api/kit/auth/logout`, (route) => {
		active = false;
		return route.fulfill({ status: 204 });
	});
	await page.route(`${origin}/api/kit/auth/oidc/cancel`, (route) => route.fulfill({ status: 204 }));
	await page.route(`${origin}/api/kit/auth/oidc/onboarding`, (route) => {
		expect(route.request().headers().authorization).toBeUndefined();
		expect(route.request().postDataJSON().state).toBe("flow");
		const input = route.request().postDataJSON();
		choices.push(input.action);
		if (input.action !== "bind") expect(input).toEqual({ action: "enter", state: "flow" });
		if (input.action === "bind" && (input.username !== "original" || input.password !== "original-password")) {
			const error = {
				code: "unauthorized",
				message: "禁止回显的关联接口详情",
				message_key: "serverErrors.invalidCredentials",
				retryable: false,
			};
			return route.fulfill({ status: 401, json: { error } });
		}
		member =
			input.action === "bind"
				? { member_id: "member_existing", username: "original", display_name: "原 Kit 成员", auth_type: "local" }
				: {
						member_id: "member_new",
						username: "kc-internal",
						display_name: "新 Kit 成员",
						auth_type: "oidc",
						has_password: false,
						oidc_bound: true,
					};
		active = true;
		return identity(route, true);
	});
	return { choices, authorizations: () => authorizations };
}

test.describe("移动端双登录", () => {
	test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });

	test("键盘缩小视口后，滚到底部仍可点击密码显隐按钮", async ({ page, baseURL }, info) => {
		const origin = String(info.project.metadata.webUrl ?? baseURL);
		await enterpriseLoginFixture(page, origin);
		await page.goto(`${origin}/?lang=en`);
		const password = page.getByLabel("Password", { exact: true });
		await password.fill("mobile-draft");
		await page.setViewportSize({ width: 390, height: 280 });
		await page.getByRole("button", { name: "Enterprise SSO" }).evaluate((button) => button.scrollIntoView());

		// 直接触摸图标中心，避免定位器自动滚动后绕开遮挡。
		const eye = await page.getByRole("button", { name: "Show password" }).boundingBox();
		await page.touchscreen.tap(eye!.x + eye!.width / 2, eye!.y + eye!.height / 2);
		await expect(page.locator("html")).toHaveAttribute("lang", "en");
		await expect(password).toHaveAttribute("type", "text");
		await expect(password).toHaveValue("mobile-draft");
		await page.getByRole("button", { name: "Hide password" }).tap();
		await expect(password).toHaveAttribute("type", "password");

		const switcher = page.getByRole("button", { name: "Switch to 中文" });
		await expect(switcher).toBeInViewport({ ratio: 1 });
		await switcher.tap();
		await expect(page.getByLabel("密码", { exact: true })).toHaveValue("mobile-draft");
	});
});

test("密码拒绝仅显示本地文案，网络、限流、服务及企业认证错误保持独立", async ({ page, baseURL }, info) => {
	const origin = String(info.project.metadata.webUrl ?? baseURL);
	await enterpriseLoginFixture(page, origin);
	await page.goto(`${origin}/?lang=zh-CN`);
	const loginUrl = `${origin}/api/kit/auth/login`;
	const form = page.locator('form[aria-labelledby="member-login-heading"]');
	const alert = form.getByRole("alert");
	const password = form.getByLabel("密码", { exact: true });
	await form.getByLabel("用户名", { exact: true }).fill("test-member");
	async function checkErrorCard() {
		await expect(alert.locator("svg")).toBeVisible();
		await expect(alert.locator("strong, button")).toHaveCount(0);
		await expect(password).toBeEditable();
		await expect(form.getByRole("button", { name: "重试", exact: true })).toHaveCount(0);
	}
	for (const [status, code, message, messageKey] of [
		[401, "unauthorized", "禁止回显的服务端详情", "serverErrors.invalidCredentials"],
		[401, "unauthorized", "网关认证失败"],
		[429, "rate_limited", "请稍后再试"],
		[503, "provider_error", "服务暂不可用"],
	] as const) {
		await page.route(
			loginUrl,
			(route) => route.fulfill({ status, json: { error: { code, message, message_key: messageKey } } }),
			{ times: 1 },
		);
		await submitVisiblePassword(page);
		await checkErrorCard();
		await expect(alert).toHaveText(messageKey ? "用户名或密码错误" : message);
	}
	await page.route(loginUrl, (route) => route.abort("failed"), { times: 1 });
	await submitVisiblePassword(page);
	await checkErrorCard();
	await expect(alert).not.toContainText("用户名或密码错误");
	await page.route(`${origin}/api/kit/auth/oidc/exchange`, (route) =>
		route.fulfill({ status: 401, json: { error: { code: "unauthorized", message: "企业身份验证失败" } } }),
	);
	await form.getByRole("button", { name: "企业登录", exact: true }).click();
	await expect(alert).toHaveText("企业身份验证失败");
	await checkErrorCard();
	// 企业凭据交换失败不应阻断再用密码登录。
	await page.route(loginUrl, (route) =>
		route.fulfill({ status: 429, json: { error: { code: "rate_limited", message: "请稍后再试" } } }),
	);
	await form.getByLabel("用户名", { exact: true }).fill("test-member");
	await submitVisiblePassword(page);
	await expect(alert).toHaveText("请稍后再试");
});

test("关联时英文凭据提示与登录页一致，冲突、限流和认证过期分别处理", async ({ page, baseURL }, info) => {
	const origin = String(info.project.metadata.webUrl ?? baseURL);
	const { choices, authorizations } = await enterpriseLoginFixture(page, origin);
	await page.goto(`${origin}/?lang=zh-CN`);
	await page.getByRole("button", { name: /English/ }).click();
	await page.getByRole("button", { name: "Enterprise SSO" }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByRole("button", { name: "Link an existing account" }).click();
	await dialog.locator('input[name="username"]').fill("original");
	const submit = async () => {
		await dialog.locator('input[name="password"]').fill("wrong-password");
		await dialog.getByRole("button", { name: "Link and sign in" }).click();
	};
	await submit();
	const alert = page.getByRole("alert");
	await expect(alert).toHaveText("Incorrect username or password");
	await expect(alert.locator("strong, button")).toHaveCount(0);
	for (const [status, code, key, expected] of [
		[409, "conflict", "serverErrors.enterpriseAlreadyLinked", "already linked"],
		[429, "rate_limited", undefined, "Too many requests"],
		[401, "unauthorized", undefined, "session has expired"],
	] as const) {
		await page.route(
			`${origin}/api/kit/auth/oidc/onboarding`,
			(route) => route.fulfill({ status, json: { error: { code, message: "服务端提示", message_key: key } } }),
			{ times: 1 },
		);
		await submit();
		await expect(alert).toContainText(expected);
	}
	await expect(dialog).toHaveCount(0);
	expect(authorizations()).toBe(1);
	await page.getByRole("button", { name: "Enterprise SSO" }).click();
	await dialog.getByRole("button", { name: "Link an existing account" }).click();
	await dialog.locator('input[name="username"]').fill("original");
	await page.route(`${origin}/api/kit/auth/oidc/onboarding`, (route) => route.abort("failed"), { times: 1 });
	await submit();
	await expect(alert).toBeVisible();
	await expect(alert).not.toContainText("Incorrect username or password");
	expect(choices).toEqual(["bind"]);
});

async function enter(page: Page) {
	const dialog = page.getByRole("dialog");
	await expect(dialog.getByText("你可以直接进入，或关联已有账号，继续使用原来的数据。", { exact: true })).toBeVisible();
	await expect(dialog.getByText("直接进入将创建独立账号，后续无法与其他已有账号合并。", { exact: true })).toBeVisible();
	await expect(dialog.getByRole("button")).toHaveCount(3);
	await expect(dialog.locator("input,img")).toHaveCount(0);
	const direct = dialog.getByRole("button", { name: "直接进入", exact: true });
	await expect(direct).toHaveAccessibleDescription("直接进入将创建独立账号，后续无法与其他已有账号合并。");
	await direct.click();
}

test("从会话深链发起企业登录使用根回调并恢复原地址", async ({ page, baseURL }, info) => {
	const origin = String(info.project.metadata.webUrl ?? baseURL);
	await enterpriseLoginFixture(page, origin);
	const deepLink = new URL("/chat/demo/session-1", origin);
	deepLink.searchParams.set("api", origin);
	deepLink.searchParams.set("lang", "zh-CN");
	await page.goto(deepLink.href);
	await page.getByRole("button", { name: "企业登录", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "欢迎使用 OpenAgentKit" });
	await expect(dialog).toBeVisible();
	await enter(page);
	await expect(dialog).toHaveCount(0);
	await expect(page.getByTestId("sidebar-new-chat")).toBeVisible();
	await expect(page).toHaveURL(deepLink.href);
});

for (const choice of ["bind", "enter"] as const) {
	test(`企业账号首次登录：${choice === "bind" ? "验证已有 Kit 账号" : "直接进入独立账号"}，重登复用同一身份`, async ({
		page,
		baseURL,
	}, info) => {
		const origin = String(info.project.metadata.webUrl ?? baseURL);
		const { choices, authorizations } = await enterpriseLoginFixture(page, origin);
		const desktopViewport = page.viewportSize();
		if (choice === "enter") await page.setViewportSize({ width: 390, height: 844 });
		await page.goto(`${origin}/?lang=zh-CN`);
		await expect(page.getByRole("button", { name: /^(密码)?登录$/ })).toBeVisible();
		const sso = page.getByRole("button", { name: "企业登录", exact: true });
		await sso.click();
		const dialog = page.getByRole("dialog", { name: "欢迎使用 OpenAgentKit" });
		await expect(dialog).toBeVisible();
		await expect(dialog).not.toContainText(/您好|new-user|enterprise-id|样例姓名|person@example.test/);
		await expect(dialog.getByText("跳过")).toHaveCount(0);
		await expect(dialog.locator("input")).toHaveCount(0);
		expect(choices).toEqual([]);
		if (choice === "bind") {
			await page.keyboard.press("Escape");
			await sso.click();
			await expect(dialog).toBeVisible();
			expect(choices).toEqual([]);
			await dialog.getByRole("button", { name: "关联已有账号" }).click();
			await dialog.getByRole("button", { name: "返回" }).click();
			await expect(dialog.getByRole("button", { name: "直接进入" })).toBeVisible();
			expect(choices).toEqual([]);
			await dialog.getByRole("button", { name: "关联已有账号" }).click();
			await dialog.getByLabel("用户名", { exact: true }).fill("original");
			const password = dialog.locator('input[name="password"]');
			await password.fill("wrong-password");
			await dialog.getByRole("button", { name: "显示密码" }).click();
			await expect(password).toHaveAttribute("type", "text");
			await dialog.getByRole("button", { name: "关联并登录", exact: true }).click();
			const alert = dialog.getByRole("alert");
			await expect(alert).toHaveText("用户名或密码错误");
			await expect(alert.locator("svg")).toBeVisible();
			await expect(alert.locator("strong, button")).toHaveCount(0);
			await expect(dialog.getByRole("button", { name: "重试" })).toHaveCount(0);
			await expect(dialog.getByLabel("用户名", { exact: true })).toHaveValue("original");
			await expect(password).toBeEmpty();
			await expect(password).toHaveAttribute("type", "password");
			await password.fill("original-password");
			await expect(alert).toHaveCount(0);
			await dialog.getByRole("button", { name: "关联并登录", exact: true }).click();
		} else {
			await dialog.getByRole("button", { name: "取消" }).click();
			await sso.click();
			await expect(dialog).toBeVisible();
			expect(choices).toEqual([]);
			await enter(page);
			if (desktopViewport) await page.setViewportSize(desktopViewport);
		}
		const vue = info.project.name.startsWith("vue");
		const menuRole = vue ? "button" : "menuitem";
		const name = choice === "bind" ? "原 Kit 成员" : "新 Kit 成员";
		const account = page.getByRole("button", { name: vue ? `账号：${name}` : name, exact: true });
		await expect(account).toBeVisible();
		const redirects = authorizations();
		await page.reload();
		await expect(account).toBeVisible();
		expect(authorizations()).toBe(redirects);
		const logoutUrl = `${origin}/api/kit/auth/logout`;
		if (choice === "enter") await page.route(logoutUrl, (route) => route.abort("failed"), { times: 1 });
		await account.hover();
		if (choice === "enter") {
			await expect(page.locator("body")).not.toContainText("kc-internal");
			await page.getByRole(menuRole, { name: "账号与安全" }).click();
			const security = page.getByRole("dialog", { name: "账号与安全" });
			await expect(security).not.toContainText(/kc-internal|修改密码|关联企业账号/);
			await security.getByRole("button", { name: "设置账号密码" }).click();
			await expect(security.locator('input[name="username"]')).toHaveValue("");
			await page.keyboard.press("Escape");
			await expect(security).toHaveCount(0);
			await account.hover();
		}
		await page.getByRole(menuRole, { name: "退出登录", exact: true }).click();
		if (choice === "enter") {
			await expect(page.locator("form").getByRole("alert")).toBeVisible();
			const revoked = page.waitForResponse(logoutUrl);
			await sso.click();
			expect((await revoked).status()).toBe(204);
		} else await sso.click();
		await expect(account).toBeVisible();
		await expect(dialog).toHaveCount(0);
		expect(choices).toEqual(choice === "bind" ? ["bind", "bind"] : ["enter"]);
	});
}
