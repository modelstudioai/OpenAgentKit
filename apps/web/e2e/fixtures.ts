import { randomUUID } from "node:crypto";
import type {
	CookieMemberAuthView,
	CreateMemberResponse,
	TemplateCreateInput,
	TemplateView,
} from "@openagentkit/sdk/protocol";
import { test as base, expect as pwExpect } from "@playwright/test";
import { ADMIN_TOKEN } from "./helpers.ts";

/**
 * 自动夹具：把 React 的「非法 HTML 嵌套」开发期警告升级成测试失败。
 *
 * 为什么值得单独立一道闸门：`<button>` 里嵌 `<button>` 在真实点击时，Chrome 把激活行为交给
 * **外层**元素，内层按钮的 onClick 永远不触发；而合成 `el.click()` 却能触发，所以单测/手动
 * `dispatchEvent` 都发现不了，只有真机或 E2E 的真实点击会暴露（2026-10-14 会话侧栏归档/删除
 * 按钮就是这么坏的）。
 */
export const test = base.extend<{
	memberToken: string | undefined;
	nestingErrors: string[];
	seedTemplate: (input: TemplateCreateInput) => Promise<TemplateView>;
}>({
	// 对话等业务用例使用独立成员。登录专项自行验证未登录、登录和退出。
	memberToken: [
		async ({ page, baseURL }, use, info) => {
			if (!info.config.metadata.signedInMember || !baseURL) return use(undefined);
			const username = `e2e-${randomUUID().slice(0, 18)}`;
			const created = await page.request.post("/api/admin/members", {
				headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
				data: { username, display_name: username, password_mode: "auto" },
			});
			pwExpect(created.status()).toBe(201);
			const { data } = (await created.json()) as CreateMemberResponse;
			if (!data.initial_password) throw new Error("测试成员缺少初始密码");
			const url = new URL(String(info.project.metadata.webUrl ?? baseURL));
			url.searchParams.set("api", baseURL);
			await page.goto(url.href);
			await page.getByLabel("用户名", { exact: true }).fill(username);
			await page.getByLabel("密码", { exact: true }).fill(data.initial_password);
			const loggedIn = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/kit/auth/login");
			await page.getByRole("button", { name: /^(密码)?登录$/ }).click();
			const response = await loggedIn;
			pwExpect(response.status()).toBe(200);
			await pwExpect(page.getByLabel("用户名", { exact: true })).toHaveCount(0);
			// 只在测试浏览器上下文中沿用 HttpOnly Cookie。夹具仅传递公开会话 ID。
			const { data: login } = (await response.json()) as { data: CookieMemberAuthView };
			pwExpect(login).not.toHaveProperty("access_token");
			pwExpect(login.session_id).toBeTruthy();
			await use(login.session_id);
		},
		{ auto: true },
	],
	request: async ({ request, playwright, page, baseURL, memberToken }, use) => {
		if (!memberToken || !baseURL) return use(request);
		const memberRequest = await playwright.request.newContext({
			baseURL,
			storageState: { cookies: await page.context().cookies(new URL("/api/kit/auth/me", baseURL).href), origins: [] },
			extraHTTPHeaders: {
				origin: new URL(page.url()).origin,
				"x-kit-session": "cookie",
				"x-kit-session-id": memberToken,
			},
		});
		try {
			// 机器管理请求必须使用独立上下文，不能继承网页 Cookie、Origin 或会话头。
			const methods = new Set(["get", "post", "put", "patch", "delete", "head", "fetch"]);
			await use(
				new Proxy(request, {
					get(target, key) {
						const original = Reflect.get(target, key);
						if (typeof original !== "function") return original;
						if (!methods.has(String(key))) return original.bind(target);
						return (path: string | { url(): string }, ...args: unknown[]) => {
							const url = new URL(typeof path === "string" ? path : path.url(), baseURL);
							const member = url.origin === new URL(baseURL).origin && url.pathname.startsWith("/api/kit/");
							const api = member ? memberRequest : target;
							return Reflect.apply(Reflect.get(api, key), api, [path, ...args]);
						};
					},
				}),
			);
		} finally {
			await memberRequest.dispose();
		}
	},
	seedTemplate: async ({ request }, use) => {
		const templates = `${process.env.KIT_E2E_API_URL ?? "http://localhost:8787"}/api/admin/templates`;
		const headers = { authorization: `Bearer ${ADMIN_TOKEN}` };
		const owned: string[] = [];
		await use(async (input) => {
			const response = await request.post(templates, { headers, data: input });
			pwExpect(response.status()).toBe(201);
			const { data } = (await response.json()) as { data: TemplateView };
			owned.push(data.template_id);
			return data;
		});
		// 释放本用例取得的远端 Agent 关联，使失败后的重试也能重新建模版。
		for (const id of owned) {
			const target = `${templates}/${id}`;
			const plan = await request.post(`${target}/delete/plan`, { headers });
			if (plan.status() === 404) continue;
			pwExpect(plan.status()).toBe(200);
			const { data } = await plan.json();
			const removed = await request.delete(target, {
				headers,
				data: { plan_id: data.plan_id, confirm_token: data.confirm_token },
			});
			pwExpect(removed.status()).toBe(200);
		}
	},
	nestingErrors: [
		async ({ page }, use) => {
			const errors: string[] = [];
			page.on("console", (message) => {
				if (message.type() === "error" && /cannot be a descendant of/.test(message.text())) {
					errors.push(message.text());
				}
			});
			await use(errors);
			pwExpect(errors, `非法 HTML 嵌套（真实点击会被外层元素吞掉）：${errors.join(" | ")}`).toEqual([]);
		},
		{ auto: true },
	],
});

export const expect = pwExpect;
