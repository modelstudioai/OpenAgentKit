import { randomUUID } from "node:crypto";
import { expect, test } from "./fixtures.ts";

test.use({ memberToken: async ({ page: _page }, use) => await use(undefined) });

test("员工注册在原卡片完成，返回不提交，注册成功只在验密后进入工作区", async ({ page, baseURL }, info) => {
	const endpoint = `${baseURL}/api/kit/auth/register`;
	const url = new URL(String(info.project.metadata.webUrl));
	url.searchParams.set("api", String(baseURL));
	url.searchParams.set("lang", "zh-CN");
	const username = `test-${randomUUID().slice(0, 10)}`;
	const password = "New-Account!26";
	let posted = 0;
	page.on("request", (request) => {
		if (request.url() === endpoint && request.method() === "POST") posted++;
	});
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(url.href);
	const initial = await page.evaluate(() => performance.timeOrigin);
	const action = (name: string) => page.getByRole("button", { name, exact: true });
	const field = (name: string) => page.getByLabel(name, { exact: true });
	const open = async () => {
		await action("注册").click();
		await expect(page.getByRole("heading", { name: "注册账号" })).toBeVisible();
		await expect(action("企业登录")).toHaveCount(0);
	};
	await open();
	await expect(field("用户名")).toBeFocused();
	await field("密码").fill(password);
	await action("显示密码").click();
	await expect(field("密码")).toHaveAttribute("type", "text");
	await action("返回登录").click();
	await expect(action("企业登录")).toBeVisible();
	await expect(field("密码")).toHaveValue("");
	await expect(field("密码")).toHaveAttribute("type", "password");
	await open();
	await field("用户名").fill(username.toUpperCase());
	await field("密码").fill(password);
	await field("确认密码").fill("different");
	await field("确认密码").press("Enter");
	await expect(page.getByRole("alert")).toContainText("两次输入的密码不一致");
	expect(posted).toBe(0);
	await field("确认密码").fill(password);
	const registering = page.waitForResponse(endpoint);
	await action("注册").evaluate((button) => {
		if (!(button instanceof HTMLButtonElement)) throw new Error("缺少注册按钮");
		button.click();
		button.click();
	});
	const response = await registering;
	expect(response.status()).toBe(204);
	expect(response.request().headers()["x-kit-session"]).toBe("cookie");
	await expect(page.getByRole("status")).toHaveText("注册成功，请输入密码登录。");
	await expect(field("用户名")).toHaveValue(username);
	await expect(field("密码")).toBeEmpty();
	await expect(field("密码")).toBeFocused();
	expect(posted).toBe(1);
	expect(await page.evaluate(() => performance.timeOrigin)).toBe(initial);
	await expect(page).toHaveURL(url.href);
	await open();
	await field("密码").fill(password);
	await field("确认密码").fill(password);
	await action("注册").click();
	await expect(page.getByRole("alert")).toContainText("用户名已被占用");
	await action("返回登录").click();
	await expect(page.getByRole("alert")).toHaveCount(0);
	await field("密码").fill(password);
	const login = page.waitForResponse(`${baseURL}/api/kit/auth/login`);
	await field("密码").press("Enter");
	const body = await (await login).json();
	expect(body.data.member.username).toBe(username);
	expect(body.data.session_id).toBeTruthy();
	await expect(action("打开导航菜单")).toBeVisible();
});

test("旧服务和关闭注册的部署都不显示入口", async ({ page, baseURL }, info) => {
	const url = new URL(String(info.project.metadata.webUrl));
	url.searchParams.set("api", String(baseURL));
	url.searchParams.set("lang", "zh-CN");
	await page.route(`${baseURL}/api/config`, async (route) => {
		const response = await route.fetch();
		const payload = await response.json();
		delete payload.data.login.member.registration;
		await route.fulfill({ response, json: payload });
	});
	await page.goto(url.href);
	await expect(page.locator("#login-password")).toBeVisible();
	await expect(page.getByRole("button", { name: "注册", exact: true })).toHaveCount(0);
});
