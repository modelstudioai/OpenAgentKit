import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CookieMemberAuthView, CreateMemberResponse, MemberUsageLimitView } from "@openagentkit/sdk/protocol";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, type KitServices, type LoginExtension } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { MemberAuthService } from "../src/service/shared/member-auth.ts";
import { openDatabaseConnection } from "../src/store/connect.ts";
import { migrateSqliteSchema } from "../src/store/db.ts";
import { KIT_SERVICES } from "../src/utils/injection-tokens.ts";
import { signJwt } from "../src/utils/jwt.ts";
import { ExampleProvider } from "./fixtures/example-provider.ts";
import { loginHeaders, readLogin, testHeaders } from "./helpers/cookie.ts";
import { restoreSqliteVersion } from "./helpers/historical-sqlite.ts";

const issuer = "https://sso.example.test/auth/realms/kit";
const password = "Local!Password2026";
function createInput(username = "verified-new-user") {
	return { action: "create", username, password, confirm_password: password };
}
const admin = `fixture-admin-${"x".repeat(32)}`;
const disposals: Array<() => Promise<void>> = [];

afterEach(async () => {
	for (const dispose of disposals.splice(0).reverse()) await dispose();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function headers(token?: string) {
	return {
		"content-type": "application/json",
		"x-kit-protocol-version": "3.0.0",
		...testHeaders(token),
	};
}

async function fixture(prepareDatabase?: (directory: string) => Promise<void>) {
	vi.useFakeTimers({ toFake: ["Date"] });
	const dir = mkdtempSync(join(tmpdir(), "kit-oidc-auth-"));
	let app: Awaited<ReturnType<typeof createApp>> | undefined;
	const httpFetch = globalThis.fetch;
	disposals.push(async () => {
		await app?.close();
		rmSync(dir, { recursive: true, force: true });
	});
	await prepareDatabase?.(dir);
	const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
	const jwk = { ...(await exportJWK(publicKey)), kid: "kit-oidc-test", alg: "RS256" };
	const fetchJwks = vi.fn(async (url: string | URL) => {
		expect(String(url)).toBe(`${issuer}/protocol/openid-connect/certs`);
		return Response.json({ keys: [jwk] });
	});
	vi.stubGlobal("fetch", fetchJwks);

	async function open(overrides: NodeJS.ProcessEnv = {}, extensions: LoginExtension[] = []) {
		await app?.close();
		app = await createApp(
			loadConfig({
				KIT_GATEWAY: "mock",
				KIT_MONGODB_URL: "off",
				KIT_SESSION_COOKIE_NAME: "oidc_session",
				KIT_AGENT_ACCESS_MODE: "prepare",
				KIT_DATA_DIR: dir,
				KIT_MACHINE_TOKENS: `fixture:${admin}`,
				KIT_JWT_SECRET: "test-legacy-secret",
				KIT_OIDC_ISSUER: issuer,
				KIT_OIDC_CLIENT_ID: "kit-web",
				KIT_OIDC_AUDIENCE: "kit-api",
				...overrides,
			}),
			extensions,
		);
		await app.listen(0, "127.0.0.1");
		const origin = await app.getUrl();
		return { request: (path: string, init?: RequestInit) => httpFetch(new URL(path, origin), init) };
	}
	function accessToken(sub: string, overrides: JWTPayload = {}) {
		const issued = Math.floor(Date.now() / 1000);
		return new SignJWT({
			iss: issuer,
			sub,
			aud: ["kit-api"],
			azp: "kit-web",
			typ: "Bearer",
			jti: randomUUID(),
			iat: issued,
			exp: issued + 300,
			...overrides,
		})
			.setProtectedHeader({ alg: "RS256", kid: jwk.kid })
			.sign(privateKey);
	}
	return {
		directory: dir,
		open,
		accessToken,
		fetchJwks,
		memberAuth: () => app!.get(MemberAuthService),
		services: () => app!.get<KitServices>(KIT_SERVICES),
	};
}

type TestApp = Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>["open"]>>;
async function responseData<T>(response: Response) {
	return ((await response.json()) as { data: T }).data;
}

function requestCreateMember(app: TestApp, username: string, passwordMode: "auto" | "custom", sub?: string) {
	return app.request("/api/admin/members", {
		method: "POST",
		headers: headers(admin),
		body: JSON.stringify({
			username,
			display_name: username,
			password_mode: passwordMode,
			...(passwordMode === "custom" ? { password } : {}),
			...(sub ? { oidc_binding: { sub } } : {}),
		}),
	});
}

async function createPasswordMember(app: TestApp, username: string) {
	const response = await requestCreateMember(app, username, "custom");
	expect(response.status).toBe(201);
	return (await responseData<{ member: { member_id: string } }>(response)).member.member_id;
}

const bindingPath = (id: string) => `/api/admin/members/${id}/oidc-binding`;
function bind(app: TestApp, memberId: string, sub: string, actor = admin) {
	return app.request(bindingPath(memberId), {
		method: "PUT",
		headers: headers(actor),
		body: JSON.stringify({ sub }),
	});
}

function onboard(app: TestApp, token: string | undefined, input: object) {
	return app.request("/api/kit/auth/oidc/onboarding", {
		method: "POST",
		headers: { ...headers(token), ...loginHeaders },
		body: JSON.stringify(input),
	});
}

function exchange(app: TestApp, token: string, extra: Record<string, string> = {}) {
	return app.request("/api/kit/auth/oidc/exchange", {
		method: "POST",
		headers: { ...headers(token), ...loginHeaders, ...extra },
	});
}

async function kitToken(app: TestApp, token: string) {
	const response = await exchange(app, token);
	expect(response.status).toBe(200);
	return (await readLogin(response)).credential;
}

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, expected?: string) {
	const decoder = new TextDecoder();
	let body = "";
	for (;;) {
		const next = await reader.read();
		if (next.done) return body;
		body += decoder.decode(next.value, { stream: true });
		if (expected && body.includes(expected)) return body;
	}
}

describe("Keycloak 员工 OIDC", () => {
	it("自动建号持久化已验证邮箱后，切换客户端的同邮箱新主体仍须首次入驻", async () => {
		const { directory, open, accessToken } = await fixture();
		const claims = { email: "verified@example.test", email_verified: true };
		const initial = await open({ KIT_MEMBER_PASSWORD_LOGIN_ENABLED: "false" });
		const created = await exchange(initial, await accessToken("persisted", claims));
		expect(created.status).toBe(200);
		const { member } = await responseData<CookieMemberAuthView>(created);
		using db = new DatabaseSync(join(directory, "kit.sqlite"), { readOnly: true });
		const accounts = () => db.prepare("SELECT member_id,email FROM kit_members WHERE type = 'member'").all();
		const bindings = () => db.prepare("SELECT * FROM kit_oidc_member_bindings WHERE type = 'member'").all();
		expect(accounts()).toEqual([{ member_id: member.member_id, email: claims.email }]);
		const before = bindings();
		expect(before).toMatchObject([{ member_id: member.member_id, subject: "persisted", revoked_at: null }]);
		const next = await open({ KIT_OIDC_CLIENT_ID: "another-client", KIT_MEMBER_PASSWORD_LOGIN_ENABLED: "true" });
		const denied = await exchange(next, await accessToken("unrelated", { ...claims, azp: "another-client" }));
		expect(denied.status).toBe(403);
		expect(await denied.json()).toMatchObject({ error: { details: { reason: "oidc_onboarding_required" } } });
		expect(bindings()).toEqual(before);
		expect(accounts()).toEqual([{ member_id: member.member_id, email: claims.email }]);
	});
	it("同 issuer 更换客户端保留原绑定，拒绝旧客户端和相同邮箱的其他主体", async () => {
		const { open, accessToken } = await fixture();
		const first = await open();
		const id = await createPasswordMember(first, "client-change");
		expect((await bind(first, id, "original")).status).toBe(200);
		const claims = { email: "same@example.test", email_verified: true };
		vi.setSystemTime(Date.now() + 2000);
		await kitToken(first, await accessToken("original", claims));
		const next = await open({ KIT_OIDC_CLIENT_ID: "new-web" });
		expect((await exchange(next, await accessToken("original", claims))).status).toBe(401);
		const current = { ...claims, azp: "new-web" };
		expect((await exchange(next, await accessToken("different", current))).status).toBe(403);
		const response = await exchange(next, await accessToken("original", current));
		expect(response.status).toBe(200);
		expect(await responseData<CookieMemberAuthView>(response)).toMatchObject({ member: { member_id: id } });
	});
	const browser = { ...headers(), "x-kit-session": "cookie", origin: "http://localhost:5173" };
	function post(app: TestApp, path: string, input: object, extra: Record<string, string> = {}) {
		return app.request(`/api/kit/auth/${path}`, {
			method: "POST",
			headers: { ...browser, ...extra },
			body: JSON.stringify(input),
		});
	}
	function cookieOf(response: Response) {
		return response.headers.getSetCookie().at(-1)!.split(";")[0]!;
	}
	it("公开客户端仅通过同一浏览器的一次性交易完成首次创建，允许取消", async () => {
		const env = await fixture();
		const app = await env.open();
		const token = await env.accessToken("first", {
			preferred_username: "first",
			name: "员工",
			email: "private@example.test",
			email_verified: false,
			secret: "hidden",
		});
		for (const cancel of [true, false]) {
			const pending = await exchange(app, token, browser);
			expect(pending.status).toBe(403);
			expect(pending.headers.get("set-cookie")).toContain("HttpOnly");
			const cookie = cookieOf(pending);
			const {
				error: { details },
			} = (await pending.json()) as { error: { details: { state: string } } };
			expect(details).toEqual({
				reason: "oidc_onboarding_required",
				state: expect.any(String),
				expires_at: expect.any(String),
				profile: { subject: "first", preferred_username: "first", display_name: "员工" },
			});
			const input = { state: details.state, action: "enter" };
			expect((await post(app, "oidc/onboarding", input)).status).toBe(401);
			expect((await post(app, "oidc/onboarding", { ...input, password }, { cookie })).status).toBe(400);
			if (cancel) expect((await post(app, "oidc/cancel", { state: details.state }, { cookie })).status).toBe(204);
			else {
				const issued = await post(app, "oidc/onboarding", input, { cookie });
				expect(await responseData(issued)).toMatchObject({
					member: { display_name: "员工", oidc_bound: true, has_password: false },
					session_id: expect.any(String),
				});
			}
			expect((await post(app, "oidc/onboarding", input, { cookie })).status).toBe(401);
		}
		expect((await exchange(app, token)).status).toBe(401);
		await createPasswordMember(app, "first");
	});

	it("Bearer 直接进入须有员工准入，同名并发只创建一个独立成员，后续仅能兑换一次", async () => {
		const env = await fixture();
		const app = await env.open({ KIT_OIDC_USER_GROUP: "/staff" });
		const local = await createPasswordMember(app, "existing");
		const input = { action: "enter" };
		expect((await onboard(app, undefined, input)).status).toBe(401);
		expect((await onboard(app, await env.accessToken("denied", { groups: ["/other"] }), input)).status).toBe(403);
		const token = await env.accessToken("incoming", { groups: ["/staff"], preferred_username: "existing" });
		expect((await onboard(app, token, { ...input, username: "existing" })).status).toBe(400);
		const results = await Promise.all([onboard(app, token, input), onboard(app, token, input)]);
		expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
		const { member } = await responseData<CookieMemberAuthView>(await exchange(app, token));
		expect(member).toMatchObject({ display_name: "企业成员", has_password: false, oidc_bound: true });
		expect(member.member_id).not.toBe(local);
		expect(member.username).toMatch(/^kc-[0-9a-f]{28}$/);
		expect((await exchange(app, token)).status).toBe(401);
		expect(await responseData(await app.request("/api/admin/members", { headers: headers(admin) }))).toHaveLength(2);
	});

	it("关闭密码时自动创建独立员工，重新启用后原账号首次设密与改密使旧会话失效", async () => {
		const env = await fixture();
		let app = await env.open();
		await createPasswordMember(app, "occupied");
		const stable = { KIT_SESSION_COOKIE_NAME: "test_staff" };
		app = await env.open({ ...stable, KIT_MEMBER_PASSWORD_LOGIN_ENABLED: "false" });
		const verify = vi.spyOn(env.memberAuth(), "verifyCredentials");
		const token = await env.accessToken("automatic", { preferred_username: "occupied" });
		expect((await onboard(app, token, { action: "enter" })).status).toBe(403);
		expect((await onboard(app, token, { action: "bind", username: "occupied", password })).status).toBe(403);
		const issued = await exchange(app, token, browser);
		const first = await responseData<CookieMemberAuthView>(issued);
		expect(first.member).toMatchObject({ has_password: false, oidc_bound: true });
		expect(first.member.username).not.toBe("occupied");
		const auth = { cookie: cookieOf(issued), "x-kit-session-id": first.session_id };
		const set = { ...createInput("mine"), action: "set" };
		expect((await post(app, "password", set, auth)).status).toBe(403);
		expect(verify).not.toHaveBeenCalled();
		app = await env.open(stable);
		expect((await post(app, "password", { ...set, username: "occupied" }, auth)).status).toBe(409);
		const updated = await post(app, "password", set, auth);
		const second = await responseData<CookieMemberAuthView>(updated);
		expect(second.member).toMatchObject({
			member_id: first.member.member_id,
			username: "mine",
			has_password: true,
			oidc_bound: true,
		});
		expect((await post(app, "password", set, auth)).status).toBe(401);
		const next = { cookie: cookieOf(updated), "x-kit-session-id": second.session_id };
		const change = {
			action: "change",
			current_password: password,
			password: "New!Password2027",
			confirm_password: "New!Password2027",
		};
		expect((await post(app, "password", { ...change, current_password: "wrong" }, next)).status).toBe(401);
		const competing = await Promise.all([post(app, "password", change, next), post(app, "password", change, next)]);
		expect(competing.map((r) => r.status).sort()).toEqual([200, 401]);
		expect((await post(app, "password", change, next)).status).toBe(401);
		expect((await post(app, "login", { username: "mine", password })).status).toBe(401);
		expect((await post(app, "login", { username: "mine", password: change.password })).status).toBe(200);
	});

	it("主动关联校验 Cookie 和公开会话标识，已占用身份不切换成员", async () => {
		const env = await fixture();
		const app = await env.open();
		const id = await createPasswordMember(app, "mine");
		await bind(app, await createPasswordMember(app, "other"), "taken");
		const login = await post(app, "login", { username: "mine", password });
		const { session_id } = await responseData<CookieMemberAuthView>(login);
		const cookie = cookieOf(login);
		const link = async (sub: string, value: string, include = true) =>
			post(
				app,
				"oidc/exchange",
				{ link_session_id: value },
				{ ...headers(await env.accessToken(sub)), ...(include ? { cookie } : {}) },
			);
		expect((await link("free", session_id, false)).status).toBe(401);
		expect((await link("free", "stale")).status).toBe(401);
		expect((await link("taken", session_id)).status).toBe(409);
		const success = await link("free", session_id);
		expect(await responseData(success)).toMatchObject({
			member: { member_id: id, has_password: true, oidc_bound: true },
			session_id: expect.not.stringMatching(session_id),
		});
		expect((await link("other", session_id)).status).toBe(401);
	});

	it("两端可独立设置组，管理回调单独配置，兼容两类 Client", () => {
		const employee = "https://web.example.test/";
		const options = {
			KIT_OIDC_ISSUER: issuer,
			KIT_OIDC_CLIENT_ID: "kit-web",
			KIT_OIDC_AUDIENCE: "kit-api",
			KIT_OIDC_CLIENT_TYPE: "confidential",
			KIT_OIDC_CLIENT_SECRET: randomUUID(),
			KIT_OIDC_REDIRECT_URIS: employee,
			KIT_OIDC_ADMIN_GROUP: "/组/管理员",
			KIT_OIDC_USER_GROUP: "/组/用户",
			KIT_OIDC_ADMIN_REDIRECT_URI: "https://console.example.test/callback",
		};
		expect(loadConfig(options).oidc).toMatchObject({
			groups: { admin: "/组/管理员", user: "/组/用户", adminRedirectUri: options.KIT_OIDC_ADMIN_REDIRECT_URI },
		});
		expect(loadConfig({ ...options, KIT_OIDC_USER_GROUP: " " }).oidc?.groups?.user).toBeUndefined();
		expect(loadConfig({ ...options, KIT_OIDC_ADMIN_GROUP: "" }).oidc?.groups?.admin).toBeUndefined();
		expect(loadConfig({ ...options, KIT_OIDC_ADMIN_REDIRECT_URI: "" }).oidc?.groups?.adminRedirectUri).toBeUndefined();
		expect(() => loadConfig({ ...options, KIT_OIDC_USER_GROUP: "用户" })).toThrow("完整 Group 路径");
		expect(() => loadConfig({ ...options, KIT_OIDC_USER_GROUP: options.KIT_OIDC_ADMIN_GROUP })).toThrow("不同");
		expect(() => loadConfig({ ...options, KIT_OIDC_ADMIN_REDIRECT_URI: employee })).toThrow("独立");
		expect(loadConfig({ ...options, KIT_OIDC_CLIENT_TYPE: "public" }).oidc?.groups?.admin).toBe("/组/管理员");
	});

	it("Public 管理员按入口准入和建号，令牌一次消费，已有绑定也需要重新准入", async () => {
		const env = await fixture();
		const origin = "https://console.example.test";
		const options = {
			KIT_CORS_ORIGINS: origin,
			KIT_OIDC_ADMIN_REDIRECT_URI: `${origin}/`,
			KIT_OIDC_USER_GROUP: "/staff",
		};
		let app = await env.open(options);
		const exchange = (token: string) =>
			app.request("/api/admin/auth/oidc/exchange", {
				method: "POST",
				headers: { ...headers(token), origin, "x-kit-session": "cookie" },
			});
		const token = await env.accessToken("enterprise-user");
		const first = await exchange(token);
		expect(first.status).toBe(200);
		const admin = await responseData<{ member_id: string; subject: string }>(first);
		expect(admin).toMatchObject({ login_method: "oidc", role: "admin" });
		expect((await exchange(token)).status).toBe(401);
		expect((await exchange(await env.accessToken("enterprise-user"))).status).toBe(200);
		const protectedConfig = { ...options, KIT_OIDC_ADMIN_GROUP: "/admin" };
		app = await env.open(protectedConfig);
		for (const groups of [undefined, [], ["/staff"], ["/admin/child"], "admin", ["/admin", 1]]) {
			expect((await exchange(await env.accessToken("enterprise-user", { groups }))).status).toBe(403);
		}
		const accepted = await exchange(await env.accessToken("enterprise-user", { groups: ["/staff", "/admin"] }));
		expect(await responseData(accepted)).toMatchObject({ member_id: admin.member_id, subject: admin.subject });
		expect(
			(
				await app.request("/api/kit/auth/oidc/exchange", {
					method: "POST",
					headers: { ...headers(await env.accessToken("enterprise-user")), origin, "x-kit-session": "cookie" },
				})
			).status,
		).toBe(403);
		app = await env.open({ ...protectedConfig, KIT_OIDC_ADMIN_REDIRECT_URI: "" });
		expect((await exchange(await env.accessToken("enterprise-user", { groups: ["/admin"] }))).status).toBe(403);
	});

	it("机密模式要求后端密钥和固定回调，误拼的客户端类型被拒绝", () => {
		const values = {
			KIT_AUTH_MODE: "oidc",
			KIT_OIDC_ISSUER: issuer,
			KIT_OIDC_CLIENT_ID: "kit-web",
			KIT_OIDC_AUDIENCE: "kit-api",
			KIT_OIDC_CLIENT_TYPE: "confidential",
		};
		expect(() => loadConfig(values)).toThrow("KIT_OIDC_CLIENT_SECRET");
		expect(() => loadConfig({ ...values, KIT_OIDC_CLIENT_TYPE: "unknown" })).toThrow("KIT_OIDC_CLIENT_TYPE");
		for (const uri of [
			"",
			"http://external.example.test/",
			"https://web.example.test/*",
			"https://web.example.test/?next=any",
		]) {
			expect(() =>
				loadConfig({ ...values, KIT_OIDC_CLIENT_SECRET: randomUUID(), KIT_OIDC_REDIRECT_URIS: uri }),
			).toThrow("KIT_OIDC_REDIRECT_URIS");
		}
	});

	it("机密登录保护浏览器回调、服务端凭据和首次绑定，随后仅凭 Kit Cookie 恢复", async () => {
		const env = await fixture();
		const origin = "https://web.example.test";
		const uri = `${origin}/employee/`;
		const secret = randomUUID();
		const refreshToken = randomUUID();
		const app = await env.open({
			KIT_OIDC_CLIENT_TYPE: "confidential",
			KIT_OIDC_CLIENT_SECRET: secret,
			KIT_OIDC_REDIRECT_URIS: uri,
			KIT_CORS_ORIGINS: origin,
			KIT_PUBLIC_BASE_URL: "https://api.example.test/kit",
			KIT_SESSION_COOKIE_SAME_SITE: "none",
		});
		const config = await (await app.request("/api/config")).text();
		expect(JSON.parse(config).data.auth.oidc).toEqual({
			issuer,
			clientId: "kit-web",
			clientType: "confidential",
			adminUsersUrl: issuer.replace("/realms/kit", "/admin/master/console/#/kit/users"),
		});
		expect(config).not.toContain(secret);
		expect(config).not.toContain(uri);
		expect((await exchange(app, await env.accessToken("confidential-sub"))).status).toBe(403);

		const browserHeaders = { ...headers(), origin, "x-kit-session": "cookie" };
		const post = (operation: string, input: object, extra: Record<string, string> = {}) =>
			app.request(`/api/kit/auth/oidc/${operation}`, {
				method: "POST",
				headers: { ...browserHeaders, ...extra },
				body: JSON.stringify(input),
			});
		async function startFlow() {
			const result = await post("start", { redirect_uri: uri });
			expect(result.status).toBe(200);
			const flowHeader = result.headers.getSetCookie()[0]!;
			expect(flowHeader).toContain("Path=/kit/api/kit/auth/oidc;");
			expect(flowHeader).toMatch(/HttpOnly; SameSite=None; Secure/);
			const { authorization_url, state } = await responseData<{ authorization_url: string; state: string }>(result);
			const authorization = new URL(authorization_url);
			expect(authorization.searchParams.get("redirect_uri")).toBe(uri);
			expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
			expect(authorization.searchParams.get("prompt")).toBe("login");
			expect(state).toBe(authorization.searchParams.get("state"));
			const nonce = authorization.searchParams.get("nonce")!;
			expect(nonce).toMatch(/^[a-zA-Z0-9_-]{43}$/);
			return { cookie: flowHeader.split(";")[0]!, state, nonce };
		}
		const noncesByCode = new Map<string, string>();
		const complete = (flow: Awaited<ReturnType<typeof startFlow>>, code: string) => {
			noncesByCode.set(code, flow.nonce);
			return post("complete", { redirect_uri: uri, state: flow.state, code }, { cookie: flow.cookie });
		};
		expect((await post("start", { redirect_uri: uri }, { origin: "https://other.example.test" })).status).toBe(403);
		expect(
			(
				await app.request("/api/kit/auth/oidc/start", {
					method: "POST",
					headers: { "content-type": "application/json", origin },
					body: JSON.stringify({ redirect_uri: uri }),
				})
			).ok,
		).toBe(false);
		expect((await post("start", { redirect_uri: `${uri}other` })).ok).toBe(false);

		const memberId = await createPasswordMember(app, "confidential");
		const calls: string[] = [];
		const badCode = randomUUID();
		const rejectedGrantCode = randomUUID();
		const missingIdTokenCode = randomUUID();
		const upstreamTokens: string[] = [];
		vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
			if (String(url) === `${issuer}/protocol/openid-connect/certs`) return env.fetchJwks(url);
			if (String(url) === `${issuer}/protocol/openid-connect/userinfo`)
				return Response.json({ sub: "confidential-sub" });
			expect(String(url)).toBe(`${issuer}/protocol/openid-connect/token`);
			const code = new URLSearchParams(String(init?.body)).get("code")!;
			calls.push(code);
			if (code === badCode) {
				return Response.json(
					{ error: "invalid_client", error_description: `upstream ${secret} ${code}` },
					{ status: 401 },
				);
			}
			if (code === rejectedGrantCode) {
				return Response.json(
					{ error: "invalid_grant", error_description: `PKCE verification failed: Code mismatch (${code})` },
					{ status: 400 },
				);
			}
			const token = await env.accessToken("confidential-sub");
			const idToken = await env.accessToken("confidential-sub", {
				aud: "kit-web",
				typ: "ID",
				nonce: noncesByCode.get(code),
			});
			upstreamTokens.push(token, idToken);
			return Response.json({
				token_type: "Bearer",
				access_token: token,
				id_token: code === missingIdTokenCode ? undefined : idToken,
				refresh_token: refreshToken,
			});
		});
		const bad = await startFlow();
		const badResponse = await complete(bad, badCode);
		expect(badResponse.status).toBe(502);
		const errorBody = await badResponse.text();
		expect(JSON.parse(errorBody).error.details.reason).toBe("oidc_client_authentication_failed");
		expect(errorBody).not.toContain(badCode);
		expect(errorBody).not.toContain(secret);

		const first = await startFlow();
		const other = await startFlow();
		const code = randomUUID();
		expect(first.cookie.split("=")[0]).not.toBe(other.cookie.split("=")[0]);
		expect((await complete({ ...first, cookie: other.cookie }, code)).ok).toBe(false);
		expect((await post("cancel", { state: other.state }, { cookie: other.cookie })).status).toBe(204);
		expect((await complete(other, code)).ok).toBe(false);
		expect(calls).toEqual([badCode]);
		const pending = await complete(first, code);
		expect(pending.status).toBe(200);
		expect(await pending.json()).toEqual({
			data: {
				status: "onboarding",
				expires_at: expect.any(String),
				profile: expect.objectContaining({ subject: expect.any(String) }),
			},
		});
		const bind = (pw: string) =>
			post(
				"onboarding",
				{ state: first.state, action: "bind", username: "confidential", password: pw },
				{ cookie: first.cookie },
			);
		expect((await bind("wrong-password")).status).toBe(401);
		const bound = await bind(password);
		expect(bound.status).toBe(200);
		expect(await bound.json()).toMatchObject({
			data: { member: { member_id: memberId }, session_id: expect.any(String) },
		});
		const cookies = bound.headers.getSetCookie();
		expect(cookies).toHaveLength(2);
		expect(cookies).toContainEqual(expect.stringContaining(`${first.cookie.split("=")[0]}=;`));
		const sessionCookie = cookies.find((c) => c.includes("Path=/kit/api/kit;"))!.split(";")[0]!;
		expect(
			await (await app.request("/api/kit/auth/me", { headers: { ...browserHeaders, cookie: sessionCookie } })).json(),
		).toMatchObject({ data: { member: { member_id: memberId } } });
		expect((await complete(first, code)).ok).toBe(false);
		expect(calls).toEqual([badCode, code]);

		const rejected = await startFlow();
		const grantFailure = await complete(rejected, rejectedGrantCode);
		expect(grantFailure.status).toBe(401);
		expect(grantFailure.headers.getSetCookie()).toHaveLength(0);
		const grantError = await grantFailure.text();
		expect(JSON.parse(grantError)).toMatchObject({
			error: { code: "unauthorized", message: "企业登录请求已失效，请重新登录" },
		});
		expect(grantError).not.toContain(rejectedGrantCode);
		expect((await complete(rejected, rejectedGrantCode)).status).toBe(401);
		expect(
			(await post("onboarding", { state: rejected.state, ...createInput() }, { cookie: rejected.cookie })).status,
		).toBe(401);
		expect(calls).toEqual([badCode, code, rejectedGrantCode]);

		vi.setSystemTime(Date.now() + 2000);
		const second = await complete(await startFlow(), randomUUID());
		expect(second.status).toBe(200);
		const signedIn = await second.text();
		expect(JSON.parse(signedIn)).toMatchObject({
			data: { status: "authenticated", session: { member: { member_id: memberId }, session_id: expect.any(String) } },
		});
		for (const sensitive of [secret, refreshToken, ...upstreamTokens]) expect(signedIn).not.toContain(sensitive);
		const missingId = await complete(await startFlow(), missingIdTokenCode);
		expect(missingId.status).toBe(401);
		expect(missingId.headers.getSetCookie()).toHaveLength(0);
		expect(await missingId.json()).toMatchObject({ error: { details: { reason: "oidc_id_token_invalid" } } });
	});

	it("首次登录凭 Kit 密码绑定已有成员，企业令牌仅可兑换一次，Kit 会话可恢复", async () => {
		const env = await fixture();
		const app = await env.open();
		const memberId = await createPasswordMember(app, "legacy");
		const token = await env.accessToken("new-sub", { preferred_username: "other-name" });
		expect(await (await exchange(app, token)).json()).toMatchObject({
			error: { details: { reason: "oidc_onboarding_required" } },
		});
		expect((await app.request("/api/kit/sessions", { headers: headers(token) })).status).toBe(401);
		const input = { action: "bind", username: "legacy", password };
		expect((await onboard(app, undefined, input)).status).toBe(401);
		expect((await onboard(app, await env.accessToken("new-sub", { aud: "wrong-api" }), input)).status).toBe(401);
		expect((await onboard(app, token, { ...input, password: "wrong" })).status).toBe(401);
		expect((await exchange(app, token)).status).toBe(403);
		expect(await responseData(await onboard(app, token, input))).toMatchObject({
			identity: { subjectId: memberId },
			member: { member_id: memberId, has_password: true },
		});
		const cookieHeaders = { origin: "http://127.0.0.1:5173", "x-kit-session": "cookie" };
		const attempts = await Promise.all([exchange(app, token, cookieHeaders), exchange(app, token, cookieHeaders)]);
		expect(attempts.map((r) => r.status).sort()).toEqual([200, 401]);
		const session = attempts.find((r) => r.ok)!;
		const cookie = session.headers.get("set-cookie")!.split(";")[0]!;
		const view = await responseData<{ session_id: string; member: { member_id: string } }>(session);
		expect(view.member.member_id).toBe(memberId);
		expect(view).not.toHaveProperty("access_token");
		expect(
			(
				await app.request("/api/kit/auth/me", {
					headers: { ...cookieHeaders, cookie, "x-kit-session-id": view.session_id },
				})
			).status,
		).toBe(200);
		expect((await app.request("/api/kit/auth/me", { headers: headers(token) })).status).toBe(401);
		expect((await onboard(app, await env.accessToken("different-sub"), input)).status).toBe(409);
		vi.setSystemTime(Date.now() + 2000);
		const restarted = await env.open();
		const renewed = await restarted.request("/api/kit/auth/me", {
			headers: headers(await kitToken(restarted, await env.accessToken("new-sub"))),
		});
		expect(await responseData(renewed)).toMatchObject({ member: { member_id: memberId } });
	});

	async function checkConcurrentOnboarding(connection: NodeJS.ProcessEnv = {}) {
		const env = await fixture();
		const app = await env.open(connection);
		const username = `sam-${randomUUID().slice(0, 18)}`;
		const subject = `sso-${username}`;
		const local = await createPasswordMember(app, username);
		const token = await env.accessToken(subject, { preferred_username: username, name: username });
		const previousToken = await env.accessToken(subject);
		expect((await onboard(app, token, { action: "skip" })).status).toBe(400);
		const duplicate = await onboard(app, token, createInput(username));
		expect(duplicate.status).toBe(409);
		expect(await duplicate.json()).toMatchObject({ error: { message_key: "serverErrors.onboardingUsernameTaken" } });
		const input = createInput(`new-${username}`);
		const results = await Promise.all([onboard(app, token, input), onboard(app, token, input)]);
		expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
		const linked = await responseData<{ member: { member_id: string; username: string; has_password: boolean } }>(
			await app.request("/api/kit/auth/me", { headers: headers(await kitToken(app, token)) }),
		);
		expect(linked.member.has_password).toBe(true);
		expect(linked.member.member_id).not.toBe(local);
		expect(linked.member.username).not.toBe(username);
		const beforeBinding = await exchange(app, previousToken);
		expect(beforeBinding.status).toBe(401);
		expect(await beforeBinding.json()).toMatchObject({ error: { details: { reason: "oidc_token_predates_binding" } } });
		vi.setSystemTime(Date.now() + 2000);
		const nextLogin = await env.accessToken(subject, { preferred_username: "changed-name" });
		expect(await responseData(await exchange(app, nextLogin))).toMatchObject({
			member: { member_id: linked.member.member_id },
		});
		const list = await responseData<unknown[]>(
			await app.request(`/api/admin/members?search=${username}`, { headers: headers(admin) }),
		);
		expect(list).toHaveLength(2);
		expect(list).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ member_id: local, oidc_bound: false }),
				expect.objectContaining({ member_id: linked.member.member_id, oidc_bound: true }),
			]),
		);
		const passwordLogin = (username: string) =>
			app.request("/api/kit/auth/login", {
				method: "POST",
				headers: headers(),
				body: JSON.stringify({ username, password }),
			});
		expect((await passwordLogin(linked.member.username)).status).toBe(200);
		expect(await responseData(await passwordLogin(username))).toMatchObject({ member: { member_id: local } });
		const bindLocal = await onboard(app, await env.accessToken(`local-${username}`), {
			action: "bind",
			username,
			password,
		});
		expect(await responseData(bindLocal)).toMatchObject({ member: { member_id: local, has_password: true } });
	}

	it("SQLite 同名冲突后并发创建只生成一个双登录成员，原成员可继续绑定", () => checkConcurrentOnboarding());
	for (const [driver, url] of [
		["mysql", process.env.KIT_TEST_MYSQL_URL],
		["postgres", process.env.KIT_TEST_POSTGRES_URL],
	] as const) {
		it.skipIf(!url)(`${driver} 同名冲突后并发创建只生成一个双登录成员，原成员可继续绑定`, () =>
			checkConcurrentOnboarding({ KIT_DB_DRIVER: driver, KIT_DATABASE_URL: url }),
		);
	}

	it("成员列表按当前 Realm 返回绑定状态并保留解绑记录", async () => {
		const env = await fixture();
		let app = await env.open();
		const memberId = await createPasswordMember(app, "realm-switch");
		const row = async () => {
			const response = await app.request("/api/admin/members?search=realm-switch", {
				headers: headers(admin),
			});
			expect(response.status).toBe(200);
			const rows = await responseData<unknown[]>(response);
			expect(rows).toHaveLength(1);
			return rows[0];
		};
		expect((await bind(app, memberId, "realm-sub")).status).toBe(200);
		expect(await row()).toMatchObject({ member_id: memberId, oidc_bound: true });
		app = await env.open({ KIT_OIDC_ISSUER: "https://sso.example.test/auth/realms/other" });
		expect(await row()).toMatchObject({ oidc_bound: false });
		app = await env.open();
		expect(await row()).toMatchObject({ oidc_bound: true });
		expect((await app.request(bindingPath(memberId), { method: "DELETE", headers: headers(admin) })).status).toBe(204);
		expect(await row()).toMatchObject({ oidc_bound: false });
		const firstLogin = await exchange(app, await env.accessToken("first-time-subject"));
		expect(firstLogin.status).toBe(403);
		expect(await firstLogin.json()).toMatchObject({ error: { details: { reason: "oidc_onboarding_required" } } });
	});

	it("从主线升级后，有历史解绑时仅管理员能授权未绑定身份，核对后可恢复自助入驻", async () => {
		const env = await fixture(async (directory) => {
			using legacy = new DatabaseSync(join(directory, "kit.sqlite"));
			restoreSqliteVersion(legacy, "038_usage_entry_identity");
			legacy
				.prepare("INSERT INTO kit_audit (at,subject,action,target) VALUES (?, ?, ?, ?)")
				.run("2026-10-02T00:00:00.000Z", "legacy-admin", "members.oidc.unbind", "member_removed");
			await expect(openDatabaseConnection({ dataDir: directory, database: { driver: "sqlite" } })).rejects.toThrow(
				"049",
			);
			expect(legacy.prepare("SELECT MAX(id) AS id FROM _kit_migrations").get()?.id).toBe("038_usage_entry_identity");
			await migrateSqliteSchema(legacy);
		});
		let app = await env.open();
		const username = "upgrade-member";
		const memberId = await createPasswordMember(app, username);
		const token = await env.accessToken("legacy-user", { preferred_username: "legacy-user" });

		for (const response of [
			await exchange(app, token),
			await onboard(app, token, createInput()),
			await onboard(app, token, { action: "bind", username, password }),
		]) {
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({ error: { details: { reason: "member_not_bound" } } });
		}
		const members = await app.request("/api/admin/members", { headers: headers(admin) });
		expect(await responseData(members)).toEqual([expect.objectContaining({ member_id: memberId, oidc_bound: false })]);

		const passwordLogin = await app.request("/api/kit/auth/login", {
			method: "POST",
			headers: headers(),
			body: JSON.stringify({ username, password }),
		});
		expect(passwordLogin.status).toBe(200);
		expect(await responseData(passwordLogin)).toMatchObject({ member: { member_id: memberId } });

		expect((await bind(app, memberId, "approved-user")).status).toBe(200);
		vi.setSystemTime(Date.now() + 2000);
		const enterpriseLogin = await exchange(app, await env.accessToken("approved-user"));
		expect(enterpriseLogin.status).toBe(200);
		expect(await responseData(enterpriseLogin)).toMatchObject({ member: { member_id: memberId } });
		expect((await app.request(bindingPath(memberId), { method: "DELETE", headers: headers(admin) })).status).toBe(204);

		app = await env.open({ KIT_OIDC_LEGACY_UNBINDS_REVIEWED: "true" });
		const revoked = await onboard(app, await env.accessToken("approved-user"), createInput());
		expect(revoked.status).toBe(403);
		expect(await revoked.json()).toMatchObject({ error: { details: { reason: "member_not_bound" } } });
		const newToken = await env.accessToken("verified-new-user");
		const onboarding = await onboard(app, newToken, createInput());
		expect(onboarding.status).toBe(200);
		const newLogin = await exchange(app, newToken);
		expect(newLogin.status).toBe(200);
		expect(await responseData(newLogin)).toMatchObject({ member: { has_password: true } });
	});

	it("默认双登录沿用存量配置，两种登录使用同一成员身份，退出按各自令牌撤销", async () => {
		const env = await fixture();
		const app = await env.open({
			KIT_AUTH_MODE: "member",
			KIT_OIDC_PASSWORD_LOGIN: "false",
		});
		const created = await requestCreateMember(app, "alice", "custom", "kc-alice");
		expect(created.status).toBe(201);
		const result = await responseData<CreateMemberResponse["data"]>(created);
		const alice = result.member.member_id;
		expect(result.oidc_binding).toMatchObject({ issuer, sub: "kc-alice", member_id: alice });
		expect(await responseData(await app.request(bindingPath(alice), { headers: headers(admin) }))).toEqual(
			result.oidc_binding,
		);
		vi.setSystemTime(Date.now() + 2000);
		expect(await (await app.request("/api/config")).json()).toMatchObject({
			data: {
				auth: {
					mode: "oidc",
					passwordLogin: true,
					oidc: {
						issuer,
						clientId: "kit-web",
						adminUsersUrl: "https://sso.example.test/auth/admin/master/console/#/kit/users",
					},
				},
			},
		});
		const login = await app.request("/api/kit/auth/login", {
			method: "POST",
			headers: headers(),
			body: JSON.stringify({ username: "alice", password }),
		});
		expect(login.status).toBe(200);
		const localToken = (await readLogin(login)).credential;
		const oidcToken = await kitToken(app, await env.accessToken("kc-alice"));
		const me = (token: string) => app.request("/api/kit/auth/me", { headers: headers(token) });
		for (const token of [localToken, oidcToken]) {
			const response = await me(token);
			expect(response.status).toBe(200);
			expect(await responseData(response)).toMatchObject({ identity: { subjectId: alice } });
		}
		expect((await me(signJwt({ sub: "legacy-user" }, "test-legacy-secret"))).status).toBe(401);
		const logout = (token: string) => app.request("/api/kit/auth/logout", { method: "POST", headers: headers(token) });
		expect((await logout(localToken)).status).toBe(204);
		expect((await me(localToken)).status).toBe(401);
		expect((await me(oidcToken)).status).toBe(200);
		expect((await logout(oidcToken)).status).toBe(204);
		expect((await me(oidcToken)).status).toBe(401);
	});

	it("在同一数据库关闭并重新开启 Keycloak，保留原成员的会话与已记账用量", async () => {
		const env = await fixture();
		const enabled = await env.open();
		const created = await requestCreateMember(enabled, "switch-member", "custom", "kc-switch-member");
		expect(created.status).toBe(201);
		const { member } = await responseData<CreateMemberResponse["data"]>(created);
		vi.setSystemTime(Date.now() + 2000);
		const enterpriseToken = await kitToken(enabled, await env.accessToken("kc-switch-member"));
		const { catalog, gateway } = env.services();
		await catalog.upsert({ slug: "switch-agent", display_name: "切换助手", remote_agent_id: "agent_mock" });
		await catalog.setStatus("switch-agent", "listed");
		const createdSession = await enabled.request("/api/kit/sessions", {
			method: "POST",
			headers: headers(enterpriseToken),
			body: JSON.stringify({ agent_slug: "switch-agent" }),
		});
		expect(createdSession.status).toBe(201);
		const { session_id: sessionId } = await responseData<{ session_id: string }>(createdSession);
		const sent = await enabled.request(`/api/kit/sessions/${sessionId}/messages`, {
			method: "POST",
			headers: headers(enterpriseToken),
			body: JSON.stringify({ text: "记录本轮用量", client_message_id: "switch-turn" }),
		});
		expect(sent.status).toBe(202);
		await vi.waitFor(async () => expect((await gateway.getSession(sessionId))?.status).toBe("idle"), {
			timeout: 5000,
		});
		const providerSession = await gateway.getSession(sessionId);
		const providerHistory = await gateway.listEvents(sessionId);
		// Provider 会话独立于 Kit 进程。重开 Kit 后仍可读取原 Provider 的详情与历史。
		function reuseProviderSession() {
			const current = env.services().gateway;
			const getSession = current.getSession.bind(current);
			const listEvents = current.listEvents.bind(current);
			vi.spyOn(current, "getSession").mockImplementation((id) =>
				id === sessionId ? Promise.resolve(providerSession) : getSession(id),
			);
			vi.spyOn(current, "listEvents").mockImplementation((id, options) =>
				id === sessionId ? Promise.resolve(providerHistory) : listEvents(id, options),
			);
		}

		async function readHistory(app: TestApp, requestHeaders: RequestInit["headers"]) {
			const sessions = await app.request("/api/kit/sessions", { headers: requestHeaders });
			expect(sessions.status).toBe(200);
			expect(await responseData(sessions)).toEqual(
				expect.arrayContaining([expect.objectContaining({ session_id: sessionId })]),
			);
			const events = await app.request(`/api/kit/sessions/${sessionId}/events`, { headers: requestHeaders });
			expect(events.status).toBe(200);
			const usage = await app.request("/api/kit/usage-limits?days=1", { headers: requestHeaders });
			expect(usage.status).toBe(200);
			const { member_id, tokens, active_seconds, daily } = await responseData<MemberUsageLimitView>(usage);
			return { member_id, tokens, active_seconds, daily, events: await responseData(events) };
		}

		const original = await readHistory(enabled, headers(enterpriseToken));
		expect(original).toMatchObject({
			member_id: member.member_id,
			tokens: { used: 200 },
			active_seconds: { used: 2 },
			daily: [{ tokens: 200, active_seconds: 2 }],
			events: expect.arrayContaining([expect.objectContaining({ type: "message", role: "assistant" })]),
		});

		const jwksRequests = env.fetchJwks.mock.calls.length;
		const browser = { ...headers(), origin: "http://localhost:5173", "x-kit-session": "cookie" };
		const disabled = await env.open({
			KIT_SSO_ENABLED: "false",
			KIT_CORS_ORIGINS: browser.origin,
			KIT_OIDC_ISSUER: undefined,
			KIT_OIDC_CLIENT_ID: undefined,
			KIT_OIDC_AUDIENCE: undefined,
			KIT_OIDC_CLIENT_TYPE: "confidential",
		});
		reuseProviderSession();
		const config = await responseData<{ auth: unknown; adminAuth?: unknown }>(await disabled.request("/api/config"));
		expect(config.auth).toEqual({ mode: "member", passwordLogin: true });
		expect(config.adminAuth).toBeUndefined();
		expect((await disabled.request("/api/kit/sessions")).status).toBe(401);
		expect((await disabled.request("/api/kit/auth/me", { headers: headers(enterpriseToken) })).status).toBe(401);
		expect((await exchange(disabled, await env.accessToken("kc-switch-member"))).status).toBe(403);
		expect((await disabled.request("/api/admin/identity", { headers: headers(admin) })).status).toBe(200);
		expect((await disabled.request(bindingPath(member.member_id), { headers: headers(admin) })).status).toBe(404);
		expect(env.fetchJwks).toHaveBeenCalledTimes(jwksRequests);

		const login = await disabled.request("/api/kit/auth/login", {
			method: "POST",
			headers: browser,
			body: JSON.stringify({ username: member.username, password }),
		});
		expect(login.status).toBe(200);
		const session = await responseData<CookieMemberAuthView>(login);
		expect(session.member.member_id).toBe(member.member_id);
		const local = {
			...browser,
			cookie: login.headers.get("set-cookie")!.split(";")[0]!,
			"x-kit-session-id": session.session_id,
		};
		expect(await readHistory(disabled, local)).toEqual(original);

		const restored = await env.open({ KIT_SSO_ENABLED: "true" });
		reuseProviderSession();
		const signedIn = await kitToken(restored, await env.accessToken("kc-switch-member"));
		expect(await readHistory(restored, headers(signedIn))).toEqual(original);
	});

	it("公开配置使用指定的用户管理页地址，保留独立的登录 issuer", async () => {
		const { open } = await fixture();
		const adminUsersUrl = "https://sso-admin.example.test/keycloak/admin/kit/console/#/kit/users";
		const app = await open({ KIT_KEYCLOAK_USERS_URL: adminUsersUrl });
		expect(await (await app.request("/api/config")).json()).toMatchObject({
			data: { auth: { oidc: { issuer, adminUsersUrl } } },
		});
	});

	it("创建时使用已绑定的 Keycloak 用户会回滚成员创建，改用其他用户可以重试", async () => {
		const { open } = await fixture();
		const app = await open();
		const created = await requestCreateMember(app, "alice", "auto", "kc-alice");
		expect(created.status).toBe(201);
		const original = await responseData<CreateMemberResponse["data"]>(created);
		expect(original.initial_password).toEqual(expect.any(String));

		const rejected = await requestCreateMember(app, "bob", "auto", "kc-alice");
		expect(rejected.status).toBe(409);
		expect(await rejected.json()).toMatchObject({ error: { code: "conflict" } });
		const list = await app.request("/api/admin/members?search=bob", { headers: headers(admin) });
		expect(list.status).toBe(200);
		expect(await responseData(list)).toEqual([]);
		expect(
			await responseData(await app.request(bindingPath(original.member.member_id), { headers: headers(admin) })),
		).toEqual(original.oidc_binding);

		const retry = await requestCreateMember(app, "bob", "auto", "kc-bob");
		expect(retry.status).toBe(201);
		expect(await responseData(retry)).toMatchObject({ oidc_binding: { issuer, sub: "kc-bob" } });
	});

	it("预绑定并重启后，原成员的会话和限额仍按相同 ID 归属", async () => {
		const env = await fixture();
		const preflight = await env.open();
		const alice = await createPasswordMember(preflight, "alice");
		const bob = await createPasswordMember(preflight, "bob");
		expect((await bind(preflight, alice, "kc-alice", "retired-token")).status).toBe(403);
		const first = await bind(preflight, alice, "kc-alice");
		expect(first.status).toBe(200);
		const binding = await first.json();
		expect(await (await bind(preflight, alice, "kc-alice")).json()).toEqual(binding);
		expect((await bind(preflight, bob, "kc-alice")).status).toBe(409);
		expect((await bind(preflight, bob, "kc-bob")).status).toBe(200);
		const oldLogin = await preflight.request("/api/kit/auth/login", {
			method: "POST",
			headers: headers(),
			body: JSON.stringify({ username: "alice", password }),
		});
		expect(oldLogin.status).toBe(200);
		const oldToken = (await readLogin(oldLogin)).credential;
		const catalog = env.services().catalog;
		await catalog.upsert({ slug: "assistant", display_name: "助手", remote_agent_id: "agent_mock" });
		await catalog.setStatus("assistant", "listed");
		const prior = await preflight.request("/api/kit/sessions", {
			method: "POST",
			headers: headers(oldToken),
			body: JSON.stringify({ agent_slug: "assistant" }),
		});
		expect(prior.status).toBe(201);
		const priorId = (await responseData<{ session_id: string }>(prior)).session_id;
		vi.setSystemTime(Date.now() + 2000);
		const app = await env.open();
		const aliceToken = await kitToken(app, await env.accessToken("kc-alice"));
		const bobToken = await kitToken(app, await env.accessToken("kc-bob"));
		const config = await app.request("/api/config");
		expect(await config.json()).toMatchObject({
			data: { auth: { mode: "oidc", passwordLogin: true, oidc: { issuer, clientId: "kit-web" } } },
		});
		const me = await app.request("/api/kit/auth/me", { headers: headers(aliceToken) });
		expect(me.status).toBe(200);
		expect(await me.json()).toMatchObject({ data: { identity: { subjectId: alice }, member: { member_id: alice } } });
		const limits = await app.request("/api/kit/usage-limits", { headers: headers(aliceToken) });
		expect(limits.status).toBe(200);
		expect(await limits.json()).toMatchObject({ data: { member_id: alice } });
		const sessions = await app.request("/api/kit/sessions", { headers: headers(aliceToken) });
		expect(await responseData(sessions)).toEqual(
			expect.arrayContaining([expect.objectContaining({ session_id: priorId })]),
		);
		const otherSessions = await app.request("/api/kit/sessions", { headers: headers(bobToken) });
		expect(await responseData(otherSessions)).toEqual([]);
		expect(await responseData(await app.request("/api/kit/auth/me", { headers: headers(oldToken) }))).toMatchObject({
			member: { member_id: alice },
		});
		expect(
			(await app.request("/api/kit/auth/me", { headers: headers(signJwt({ sub: alice }, "test-legacy-secret")) }))
				.status,
		).toBe(401);
		expect((await app.request("/api/admin/members", { headers: headers(aliceToken) })).status).toBe(401);
		expect((await app.request("/api/admin/members", { headers: headers(admin) })).status).toBe(200);
		expect(env.fetchJwks).toHaveBeenCalledTimes(1);
	});

	it("拒绝用途错误的令牌，退出或解绑立即收回访问和订阅", async () => {
		const env = await fixture();
		const app = await env.open();
		const alice = await createPasswordMember(app, "alice");
		await bind(app, alice, "kc-alice");
		vi.setSystemTime(Date.now() + 2000);
		const me = (token: string) => app.request("/api/kit/auth/me", { headers: headers(token) });
		for (const claims of [
			{ iss: "https://wrong.example.test/realms/kit" },
			{ aud: "another-api" },
			{ azp: "another-client" },
			{ typ: "ID" },
			{ exp: Math.floor(Date.now() / 1000) - 1 },
		]) {
			expect((await exchange(app, await env.accessToken("kc-alice", claims))).status).toBe(401);
		}
		const unbound = await exchange(app, await env.accessToken("unknown"));
		expect(unbound.status).toBe(403);
		expect(await unbound.json()).toMatchObject({ error: { details: { reason: "oidc_onboarding_required" } } });
		const catalog = env.services().catalog;
		await catalog.upsert({ slug: "assistant", display_name: "助手", remote_agent_id: "agent_mock" });
		await catalog.setStatus("assistant", "listed");
		const token = await kitToken(app, await env.accessToken("kc-alice"));
		const created = await app.request("/api/kit/sessions", {
			method: "POST",
			headers: headers(token),
			body: JSON.stringify({ agent_slug: "assistant" }),
		});
		expect(created.status).toBe(201);
		const id = (await responseData<{ session_id: string }>(created)).session_id;
		const openStream = async (access: string) => {
			const response = await app.request(`/api/kit/sessions/${id}/stream`, { headers: headers(access) });
			expect(response.status).toBe(200);
			const reader = response.body!.getReader();
			expect(await readUntil(reader, "event: ready")).toContain("event: ready");
			return reader;
		};
		const first = await openStream(token);
		expect((await app.request("/api/kit/auth/logout", { method: "POST", headers: headers(token) })).status).toBe(204);
		expect(await readUntil(first)).toContain('"code":"unauthorized"');
		expect((await me(token)).status).toBe(401);
		const fresh = await kitToken(app, await env.accessToken("kc-alice"));
		const second = await openStream(fresh);
		expect((await app.request(bindingPath(alice), { method: "DELETE", headers: headers(admin) })).status).toBe(204);
		expect(await readUntil(second)).toContain('"code":"unauthorized"');
		expect((await me(fresh)).status).toBe(401);
		expect((await onboard(app, await env.accessToken("kc-alice"), createInput())).status).toBe(403);
		expect((await bind(app, alice, "kc-alice")).status).toBe(200);
		expect((await me(fresh)).status).toBe(401);
		vi.setSystemTime(Date.now() + 2000);
		expect((await exchange(app, await env.accessToken("kc-alice"))).status).toBe(200);
		expect(
			(await env.services().audit.list())
				.filter(({ action }) => action.startsWith("members.oidc."))
				.map(({ action, target }) => [action, target]),
		).toEqual([
			["members.oidc.bind", alice],
			["members.oidc.unbind", alice],
			["members.oidc.bind", alice],
		]);
	});
});

const exampleIssuer = "https://id.example.test/identity";
function exampleSource(): LoginExtension {
	return {
		id: "example",
		label: "Example",
		roles: ["member", "admin"],
		provider: new ExampleProvider(exampleIssuer, loginHeaders.origin, randomUUID()),
	};
}

it("仅注册扩展时管理员建号使用默认员工来源，未启用的来源不能回退", async () => {
	const env = await fixture();
	const app = await env.open({ KIT_SSO_ENABLED: "false" }, [exampleSource()]);
	const created = await requestCreateMember(app, "alice", "custom", "alice-id");
	expect(created.status, await created.clone().text()).toBe(201);
	const { member, oidc_binding } = await responseData<CreateMemberResponse["data"]>(created);
	expect(oidc_binding).toMatchObject({ issuer: exampleIssuer, sub: "alice-id", member_id: member.member_id });
	const path = bindingPath(member.member_id);
	expect(await responseData(await app.request(path, { headers: headers(admin) }))).toEqual(oidc_binding);
	expect((await app.request(path, { headers: { ...headers(admin), "x-kit-auth-source": "keycloak" } })).status).toBe(
		403,
	);
});

it("管理端专用扩展不能作为员工默认来源", async () => {
	const env = await fixture();
	const app = await env.open({ KIT_SSO_ENABLED: "false" }, [{ ...exampleSource(), roles: ["admin"] }]);
	expect((await requestCreateMember(app, "alice", "custom", "alice-id")).status).toBe(400);
	expect((await requestCreateMember(app, "alice", "custom")).status).toBe(201);
});

async function extensionSession(app: TestApp, role: "admin" | "kit") {
	const redirect_uri = loginHeaders.origin + (role === "admin" ? "/admin/" : "/");
	const post = (step: string, body: object, cookie = "") =>
		app.request(`/api/${role}/auth/oidc/${step}`, {
			method: "POST",
			headers: { ...headers(), cookie, "x-kit-auth-source": "example" },
			body: JSON.stringify(body),
		});
	const start = await post("start", { redirect_uri });
	expect(start.status, await start.clone().text()).toBe(200);
	const { state } = await responseData<{ state: string }>(start);
	const result = await post(
		"complete",
		{ redirect_uri, state, code: randomUUID() },
		start.headers.getSetCookie()[0]!.split(";")[0],
	);
	expect(result.status, await result.clone().text()).toBe(200);
	const cookie = result.headers
		.getSetCookie()
		.map((value) => value.split(";")[0]!)
		.find((value) => !value.endsWith("="))!;
	return { ...headers(), cookie };
}

it("加装扩展后旧绑定与会话继续有效，解绑扩展只撤销该来源的员工会话", async () => {
	const env = await fixture();
	const opts = { KIT_CORS_ORIGINS: loginHeaders.origin };
	const before = await env.open(opts);
	const created = await requestCreateMember(before, "alice", "custom", "alice-id");
	expect(created.status).toBe(201);
	const { member, oidc_binding } = await responseData<CreateMemberResponse["data"]>(created);
	const id = member.member_id;
	expect(oidc_binding).toMatchObject({ issuer, member_id: id });
	vi.setSystemTime(Date.now() + 2000);
	const original = headers(await kitToken(before, await env.accessToken("alice-id")));
	const login = await before.request("/api/kit/auth/login", {
		method: "POST",
		headers: headers(),
		body: JSON.stringify({ username: "alice", password }),
	});
	const local = headers((await readLogin(login)).credential);
	const source = exampleSource();
	const app = await env.open(opts, [source]);
	const path = bindingPath(id);
	const adminHeaders = headers(admin);
	expect(await responseData(await app.request(path, { headers: adminHeaders }))).toEqual(oidc_binding);
	const selected = { ...adminHeaders, "x-kit-auth-source": "example" };
	const link = await app.request(path, { method: "PUT", headers: selected, body: JSON.stringify({ sub: "alice-id" }) });
	expect(await responseData(link)).toMatchObject({ issuer: exampleIssuer, member_id: id });
	vi.setSystemTime(Date.now() + 2000);
	vi.stubGlobal("fetch", async () => Response.json({ access_token: "mock", id_token: "mock" }));
	vi.spyOn(source.provider, "verify").mockImplementation(async () => ({
		subject: "alice-id",
		subjectKey: source.provider.keyOf("alice-id"),
		tokenKey: source.provider.keyOf(randomUUID()),
		issuedAt: Date.now(),
		expiresAt: new Date(Date.now() + 60000).toISOString(),
		profile: {},
		groups: ["/staff", "/owners"],
	}));
	vi.spyOn(source.provider, "verifyIdToken").mockResolvedValue({});
	const employee = await extensionSession(app, "kit");
	const owner = await extensionSession(app, "admin");
	const me = (h: Record<string, string>) => app.request("/api/kit/auth/me", { headers: h });
	const identity = () => app.request("/api/admin/identity", { headers: owner });
	expect(await responseData(await me(employee))).toMatchObject({ identity: { subjectId: id } });
	expect((await identity()).status).toBe(200);
	expect((await app.request(path, { method: "DELETE", headers: selected })).status).toBe(204);
	expect((await me(employee)).status).toBe(401);
	expect((await identity()).status).toBe(200);
	for (const h of [original, local])
		expect(await responseData(await me(h))).toMatchObject({ identity: { subjectId: id } });
	expect(await responseData(await app.request(path, { headers: adminHeaders }))).toEqual(oidc_binding);
});
