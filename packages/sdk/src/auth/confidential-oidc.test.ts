import { afterEach, describe, expect, it, vi } from "vitest";
import type { CookieMemberAuthView } from "../protocol/index.ts";
import type { ConfidentialOidcBrowser, ConfidentialOidcReturn } from "./confidential-oidc.ts";
import { createCookieMemberAuthController } from "./cookie-member-auth.ts";
import type { MemberAuthController } from "./member-auth.ts";

const redirectUri = "https://web.example/portal/";
const authUrl = "https://idp.example/login";
const json = (data: unknown) => Response.json({ data });
const denied = (messageKey?: string) =>
	Response.json({ error: { code: "unauthorized", message: "denied", message_key: messageKey } }, { status: 401 });
const controllers: MemberAuthController[] = [];
afterEach(() => {
	for (const controller of controllers.splice(0)) controller.dispose();
});

function member(name: string): CookieMemberAuthView {
	const time = new Date().toISOString();
	return {
		identity: { subjectId: name },
		member: {
			member_id: name,
			display_name: name,
			username: name,
			status: "active",
			has_password: true,
			created_at: time,
			updated_at: time,
		},
		session_id: `session_${name}`,
		expires_at: new Date(Date.now() + 300_000).toISOString(),
	};
}
function tab(initial: ConfidentialOidcReturn | null) {
	let stored = initial;
	return {
		redirectUri,
		restore: () => stored,
		redirect: vi.fn(),
		savePending(value) {
			stored = value;
		},
		clear() {
			stored = null;
		},
	} satisfies ConfidentialOidcBrowser;
}
function open(browser: ConfidentialOidcBrowser, fetchImpl: typeof fetch) {
	const controller = createCookieMemberAuthController({
		mode: "oidc",
		baseUrl: "https://api.example/test",
		passwordLogin: true,
		confidentialOidc: browser,
		fetchImpl,
	});
	controllers.push(controller);
	return controller;
}

describe("机密客户端浏览器会话", () => {
	it("回调直接签发 Kit 会话，复核同次签发 Cookie 后才允许业务调用", async () => {
		const account = member("alice");
		const calls: string[] = [];
		const browser = tab(null);
		const fetchImpl: typeof fetch = async (url, init) => {
			const op = String(url).split("/").at(-1)!;
			calls.push(op);
			const headers = new Headers(init?.headers);
			expect(headers.get("authorization")).toBeNull();
			expect(headers.get("x-kit-session")).toBe("cookie");
			expect(init?.credentials).toBe("include");
			if (op === "start") {
				expect(JSON.parse(String(init?.body))).toEqual({ redirect_uri: redirectUri });
				return json({ authorization_url: authUrl, state: "state-a" });
			}
			if (op === "complete") {
				expect(JSON.parse(String(init?.body))).toEqual({ state: "state-a", code: "code-a", redirect_uri: redirectUri });
				return json({ status: "authenticated", session: account });
			}
			if (!calls.includes("complete")) return denied();
			expect(headers.get("x-kit-session-id")).toBe(account.session_id);
			return json(op === "agents" ? [] : account);
		};
		const first = open(browser, fetchImpl);
		await first.start();
		await first.loginWithOidc();
		expect(browser.redirect).toHaveBeenCalledWith(authUrl, undefined, "state-a");
		first.dispose();

		const returned = open(tab({ kind: "code", state: "state-a", code: "code-a" }), fetchImpl);
		await returned.start();
		expect(returned.getSnapshot().member?.member_id).toBe("alice");
		await returned.getSnapshot().client!.agents();
		expect(calls).toEqual(["me", "me", "start", "me", "complete", "me", "agents"]);
	});

	it("首次登录刷新仍待绑定，输错密码可以重试，创建后只签发一次", async () => {
		const account = member("first");
		const tabState = tab({ kind: "code", state: "state-a", code: "code-a" });
		const calls: string[] = [];
		let cookie = false;
		const fetchImpl: typeof fetch = async (url, init) => {
			const op = String(url).split("/").at(-1)!;
			calls.push(op);
			if (op === "me") return cookie ? json(account) : denied();
			if (op === "complete") return json({ status: "onboarding", expires_at: account.expires_at });
			expect(op).toBe("onboarding");
			const body = JSON.parse(String(init?.body));
			expect(body.state).toBe("state-a");
			if (body.action === "bind") return denied("serverErrors.invalidCredentials");
			expect(body).toEqual({
				action: "create",
				username: "tester",
				password: "Valid123!",
				confirm_password: "Valid123!",
				state: "state-a",
			});
			cookie = true;
			return json(account);
		};
		const first = open(tabState, fetchImpl);
		await first.start();
		expect(first.getSnapshot().status).toBe("onboarding");
		first.dispose();
		const reloaded = open(tabState, fetchImpl);
		await reloaded.start();
		expect(reloaded.getSnapshot()).toMatchObject({ status: "onboarding", client: null });
		await expect(
			reloaded.completeOidcOnboarding({ action: "bind", username: "alice", password: "invalid" }),
		).rejects.toThrow("denied");
		expect(reloaded.getSnapshot().status).toBe("onboarding");
		await Promise.all([
			reloaded.completeOidcOnboarding({
				action: "create",
				username: "tester",
				password: "Valid123!",
				confirm_password: "Valid123!",
			}),
			reloaded.completeOidcOnboarding({
				action: "create",
				username: "tester",
				password: "Valid123!",
				confirm_password: "Valid123!",
			}),
		]);
		expect(reloaded.getSnapshot().member?.member_id).toBe("first");
		expect(calls.filter((op) => op === "complete")).toHaveLength(1);
		expect(calls.filter((op) => op === "onboarding")).toHaveLength(2);
	});

	it("其他标签换号后阻止提交旧的绑定弹窗", async () => {
		const prior = member("old");
		let account = prior;
		const browser = tab({
			kind: "onboarding",
			state: "state-a",
			expires_at: prior.expires_at,
			previousSessionId: prior.session_id,
		});
		const fetchImpl: typeof fetch = async (url) => {
			expect(String(url)).toMatch(/\/me$/);
			return json(account);
		};
		const controller = open(browser, fetchImpl);
		await controller.start();
		expect(controller.getSnapshot().status).toBe("onboarding");
		account = member("other");
		await expect(
			controller.completeOidcOnboarding({
				action: "create",
				username: "tester",
				password: "Valid123!",
				confirm_password: "Valid123!",
			}),
		).rejects.toThrow("账号已切换");
		expect(controller.getSnapshot()).toMatchObject({ status: "signed-out", client: null });
		await controller.retry();
		expect(controller.getSnapshot().member).toBeNull();
	});

	it("授权回调被取消时仅关闭该 state 的登录事务，不退出其他 Kit 会话", async () => {
		const controller = open(tab({ kind: "cancel", state: "denied" }), async (url, init) => {
			expect(String(url)).toMatch(/\/oidc\/cancel$/);
			expect(JSON.parse(String(init?.body))).toEqual({ state: "denied" });
			return new Response(null, { status: 204 });
		});
		await controller.start();
		expect(controller.getSnapshot()).toMatchObject({
			status: "signed-out",
			client: null,
			error: "企业登录已取消，请重新登录",
		});
	});

	it("签发回执丢失时不会重发授权码或采用不明确的 Cookie", async () => {
		let completed = false;
		const controller = open(tab({ kind: "code", state: "state-a", code: "code-a" }), async (url) => {
			if (String(url).endsWith("/me")) return completed ? json(member("other")) : denied();
			expect(completed).toBe(false);
			completed = true;
			throw new TypeError("lost response");
		});
		await controller.start();
		await controller.retry();
		expect(controller.getSnapshot()).toMatchObject({ status: "signed-out", client: null });
	});
});

it("仅未登录时自动启动指定企业源，显式选择后仅向 OIDC 请求附加来源", async () => {
	const ids: string[] = [];
	const browser = tab(null);
	const items = ["local", "team"].map((id) => ({
		id,
		label: id,
		issuer: authUrl,
		clientId: id,
		clientType: "confidential" as const,
	}));
	const controller = createCookieMemberAuthController({
		baseUrl: "https://api.example",
		mode: "oidc",
		passwordLogin: true,
		sources: { items, current: "local", automatic: "team", create: () => ({ confidentialOidc: browser }) },
		fetchImpl: async (url, init) => {
			const header = new Headers(init?.headers).get("x-kit-auth-source");
			if (String(url).endsWith("/oidc/start")) {
				ids.push(header ?? "");
				return json({ authorization_url: authUrl, state: "a".repeat(43) });
			}
			expect(header).toBeNull();
			return denied();
		},
	});
	controllers.push(controller);
	await controller.start();
	expect(ids).toEqual(["team"]);
	await controller.loginWithSource!("local");
	expect(ids).toEqual(["team", "local"]);
	await expect(controller.loginWithSource!("missing")).rejects.toThrow();
	expect(browser.redirect).toHaveBeenCalledTimes(2);
});
