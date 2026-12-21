import { PROTOCOL_VERSION } from "@openagentkit/sdk/protocol";
import { expect, test } from "./fixtures.ts";
import { submitConsoleLogin } from "./helpers.ts";

const apiBase = process.env.KIT_E2E_API_URL ?? "http://localhost:8787";
const consoleBase = process.env.KIT_E2E_CONSOLE_URL ?? "http://localhost:5174";

test("管理端：自定义跨域地址读取模版列表，公开配置不携带令牌", async ({ page }) => {
	const configPromise = page.waitForResponse(`${apiBase}/api/config`);
	await page.goto(`${consoleBase}/?api=${encodeURIComponent(apiBase)}`);
	const config = await configPromise;
	expect(config.ok()).toBe(true);
	expect(config.request().headers().authorization).toBeUndefined();
	expect(config.headers()["access-control-allow-origin"]).toBe(consoleBase);

	const templatesPromise = page.waitForResponse((response) =>
		response.url().startsWith(`${apiBase}/api/admin/templates?`),
	);
	await submitConsoleLogin(page);
	const templates = await templatesPromise;
	expect(templates.ok()).toBe(true);
	expect(templates.request().headers().authorization).toBeUndefined();
	expect(templates.request().headers()["x-kit-session"]).toBe("cookie");
	expect(templates.request().headers()["x-kit-session-id"]).toBeTruthy();
	expect(templates.headers()["access-control-allow-origin"]).toBe(consoleBase);
	await expect(page.getByRole("region", { name: "模版列表", exact: true })).toBeVisible();
});

test("管理端：切换后端先登录对应服务，不外发原后端令牌", async ({ page }) => {
	const otherBase = "https://other-backend.example/tenant";
	const requests: string[] = [];
	await page.addInitScript(() => localStorage.setItem("kit_admin_token", "legacy-must-not-travel"));
	await page.route(
		(url) => url.href.startsWith(`${otherBase}/api/`),
		async (route) => {
			const req = route.request();
			const headers = {
				"access-control-allow-origin": consoleBase,
				"access-control-allow-credentials": "true",
				"access-control-allow-methods": "GET, OPTIONS",
				"access-control-allow-headers": "content-type, x-kit-protocol-version, x-kit-session, x-kit-session-id",
			};
			if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
			expect(req.headers().authorization).toBeUndefined();
			expect(req.headers()["x-kit-session-id"]).toBeUndefined();
			expect(await req.headerValue("cookie")).toBeNull();
			requests.push(req.url());
			return route.fulfill({ headers, json: { data: { apiBaseUrl: "", protocolVersion: PROTOCOL_VERSION } } });
		},
	);
	const original = `${consoleBase}/?api=${encodeURIComponent(apiBase)}`;
	await page.goto(original);
	await submitConsoleLogin(page);
	await expect(page.getByRole("region", { name: "模版列表", exact: true })).toBeVisible();
	await page.goto(`${consoleBase}/?api=${encodeURIComponent(otherBase)}`);
	await expect(page.getByText("当前站点未开放管理端登录，请联系部署管理员。")).toBeVisible();
	expect(requests).toEqual([`${otherBase}/api/config`]);
	await page.goto(original);
	await expect(page.getByRole("region", { name: "模版列表", exact: true })).toBeVisible();
});

test("管理端：公开配置失败只显示重试，恢复后才加载管理页面", async ({ page }) => {
	const adminRequests: string[] = [];
	page.on("request", (request) => {
		if (new URL(request.url()).pathname.startsWith("/api/admin/")) adminRequests.push(request.url());
	});
	await page.addInitScript(() => localStorage.setItem("kit_admin_token", "e2e-token"));
	await page.route("**/api/config", (route) =>
		route.fulfill({
			status: 503,
			contentType: "application/json",
			body: JSON.stringify({ error: { code: "provider_error", message: "配置暂不可用" } }),
		}),
	);
	await page.goto(consoleBase);
	await expect(page.getByText("配置暂不可用")).toBeVisible();
	expect(adminRequests).toEqual([]);
	await page.unroute("**/api/config");
	await page.getByRole("button", { name: "重试" }).click();
	await submitConsoleLogin(page);
	await expect(page.getByRole("region", { name: "模版列表", exact: true })).toBeVisible();
	expect(adminRequests.length).toBeGreaterThan(0);
});

test("管理端：无令牌与错令牌被拒", async ({ playwright }) => {
	const request = await playwright.request.newContext({ baseURL: apiBase });
	try {
		expect((await request.get("/api/admin/identity")).status()).toBe(401);
		expect((await request.get("/api/admin/identity", { headers: { authorization: "Bearer wrong" } })).status()).toBe(
			403,
		);
	} finally {
		await request.dispose();
	}
});
