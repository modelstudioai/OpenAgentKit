import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CreateMemberResponse } from "@openagentkit/sdk/protocol";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, type KitServices } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { KIT_SERVICES } from "../src/utils/injection-tokens.ts";
import { signJwt } from "../src/utils/jwt.ts";

const issuer = "https://sso.example.test/auth/realms/kit";
const password = "Local!Password2026";
const admin = "test-admin";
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
		...(token ? { authorization: `Bearer ${token}` } : {}),
	};
}

async function fixture() {
	vi.useFakeTimers({ toFake: ["Date"] });
	const dir = mkdtempSync(join(tmpdir(), "kit-oidc-auth-"));
	let app: Awaited<ReturnType<typeof createApp>> | undefined;
	const httpFetch = globalThis.fetch;
	disposals.push(async () => {
		await app?.close();
		rmSync(dir, { recursive: true, force: true });
	});
	const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
	const jwk = { ...(await exportJWK(publicKey)), kid: "kit-oidc-test", alg: "RS256" };
	const fetchJwks = vi.fn(async (url: string | URL) => {
		expect(String(url)).toBe(`${issuer}/protocol/openid-connect/certs`);
		return Response.json({ keys: [jwk] });
	});
	vi.stubGlobal("fetch", fetchJwks);

	async function open(mode: "member" | "oidc", overrides: NodeJS.ProcessEnv = {}) {
		await app?.close();
		app = await createApp(
			loadConfig({
				KIT_GATEWAY: "mock",
				KIT_DATA_DIR: dir,
				ADMIN_TOKEN: admin,
				KIT_ADMIN_TOKENS: "test-auditor:auditor",
				KIT_AUTH_MODE: mode,
				KIT_JWT_SECRET: "test-legacy-secret",
				KIT_OIDC_ISSUER: issuer,
				KIT_OIDC_CLIENT_ID: "kit-web",
				KIT_OIDC_AUDIENCE: "kit-api",
				...overrides,
			}),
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
	return { open, accessToken, services: () => app!.get<KitServices>(KIT_SERVICES), fetchJwks };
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
			auth_type: "local",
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
		headers: headers(token),
		body: JSON.stringify(input),
	});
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
	it("首次登录凭 Kit 密码绑定已有成员，原令牌继续访问，再次登录直接恢复", async () => {
		const env = await fixture();
		const app = await env.open("oidc");
		const memberId = await createPasswordMember(app, "legacy");
		const token = await env.accessToken("new-sub", { preferred_username: "other-name" });
		const me = () => app.request("/api/kit/auth/me", { headers: headers(token) });
		expect(await (await me()).json()).toMatchObject({ error: { details: { reason: "oidc_onboarding_required" } } });
		expect((await app.request("/api/kit/sessions", { headers: headers(token) })).status).toBe(403);
		const input = { action: "bind", username: "legacy", password };
		expect((await onboard(app, undefined, input)).status).toBe(401);
		expect((await onboard(app, await env.accessToken("new-sub", { aud: "wrong-api" }), input)).status).toBe(401);
		expect((await onboard(app, token, { ...input, password: "wrong" })).status).toBe(401);
		expect((await me()).status).toBe(403);
		expect(await responseData(await onboard(app, token, input))).toMatchObject({
			identity: { subjectId: memberId },
			member: { member_id: memberId, auth_type: "local" },
		});
		expect((await me()).status).toBe(200);
		expect((await onboard(app, await env.accessToken("different-sub"), input)).status).toBe(409);
		vi.setSystemTime(Date.now() + 2000);
		const restarted = await env.open("oidc");
		const renewed = await restarted.request("/api/kit/auth/me", { headers: headers(await env.accessToken("new-sub")) });
		expect(await responseData(renewed)).toMatchObject({ member: { member_id: memberId } });
	});

	async function checkConcurrentOnboarding(connection: NodeJS.ProcessEnv = {}) {
		const env = await fixture();
		const app = await env.open("oidc", connection);
		const username = `sam-${randomUUID().slice(0, 18)}`;
		const subject = `sso-${username}`;
		const local = await createPasswordMember(app, username);
		const token = await env.accessToken(subject, { preferred_username: username, name: username });
		const previousToken = await env.accessToken(subject);
		const results = await Promise.all([
			onboard(app, token, { action: "skip" }),
			onboard(app, token, { action: "skip" }),
		]);
		expect(results.some((r) => r.status === 200)).toBe(true);
		expect(results.every((r) => r.status === 200 || r.status === 409)).toBe(true);
		const linked = await responseData<{ member: { member_id: string; username: string; auth_type: string } }>(
			await app.request("/api/kit/auth/me", { headers: headers(token) }),
		);
		expect(linked.member.auth_type).toBe("oidc");
		expect(linked.member.member_id).not.toBe(local);
		expect(linked.member.username).not.toBe(username);
		const beforeBinding = await app.request("/api/kit/auth/me", { headers: headers(previousToken) });
		expect(beforeBinding.status).toBe(401);
		expect(await beforeBinding.json()).toMatchObject({ error: { details: { reason: "oidc_token_predates_binding" } } });
		vi.setSystemTime(Date.now() + 2000);
		const nextLogin = await env.accessToken(subject, { preferred_username: "changed-name" });
		expect(await responseData(await app.request("/api/kit/auth/me", { headers: headers(nextLogin) }))).toMatchObject({
			member: { member_id: linked.member.member_id, auth_type: "oidc" },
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
		expect((await passwordLogin(linked.member.username)).status).toBe(401);
		expect(await responseData(await passwordLogin(username))).toMatchObject({ member: { member_id: local } });
		const bindLocal = await onboard(app, await env.accessToken(`local-${username}`), {
			action: "bind",
			username,
			password,
		});
		expect(await responseData(bindLocal)).toMatchObject({ member: { member_id: local, auth_type: "local" } });
	}

	it("SQLite 同名用户并发跳过时只创建一个仅 SSO 成员，原成员可继续绑定", () => checkConcurrentOnboarding());
	for (const [driver, url] of [
		["mysql", process.env.KIT_TEST_MYSQL_URL],
		["postgres", process.env.KIT_TEST_POSTGRES_URL],
	] as const) {
		it.skipIf(!url)(`${driver} 同名用户并发跳过时只创建一个仅 SSO 成员，原成员可继续绑定`, () =>
			checkConcurrentOnboarding({ KIT_DB_DRIVER: driver, KIT_DATABASE_URL: url }),
		);
	}

	it("成员列表按当前 Realm 返回绑定状态，保留解绑记录并在关闭 Keycloak 后省略该字段", async () => {
		const env = await fixture();
		let app = await env.open("member");
		const memberId = await createPasswordMember(app, "realm-switch");
		const row = async () => {
			const response = await app.request("/api/admin/members?search=realm-switch", {
				headers: headers("test-auditor"),
			});
			expect(response.status).toBe(200);
			const rows = await responseData<unknown[]>(response);
			expect(rows).toHaveLength(1);
			return rows[0];
		};
		expect((await bind(app, memberId, "realm-sub")).status).toBe(200);
		expect(await row()).toMatchObject({ member_id: memberId, oidc_bound: true });
		app = await env.open("oidc", { KIT_OIDC_ISSUER: "https://sso.example.test/auth/realms/other" });
		expect(await row()).toMatchObject({ oidc_bound: false });
		app = await env.open("oidc");
		expect(await row()).toMatchObject({ oidc_bound: true });
		expect((await app.request(bindingPath(memberId), { method: "DELETE", headers: headers(admin) })).status).toBe(204);
		expect(await row()).toMatchObject({ oidc_bound: false });
		app = await env.open("member", { KIT_KEYCLOAK_ENABLED: "false" });
		expect(await row()).not.toHaveProperty("oidc_bound");
	});

	it("同时启用两种登录时使用同一成员身份，退出按各自令牌撤销", async () => {
		const env = await fixture();
		const app = await env.open("oidc", { KIT_OIDC_PASSWORD_LOGIN: "false" });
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
		const { access_token: localToken } = await responseData<{ access_token: string }>(login);
		const oidcToken = await env.accessToken("kc-alice");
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

	it("关闭 Keycloak 时使用成员登录并停用企业绑定", async () => {
		const env = await fixture();
		const setup = await env.open("member");
		const memberId = await createPasswordMember(setup, "alice");
		expect((await bind(setup, memberId, "kc-alice")).status).toBe(200);

		const app = await env.open("oidc", { KIT_KEYCLOAK_ENABLED: "false" });
		const config = await responseData<{ auth: unknown }>(await app.request("/api/config"));
		expect(config.auth).toEqual({ mode: "member", passwordLogin: true });
		expect((await app.request(bindingPath(memberId), { headers: headers(admin) })).status).toBe(404);

		const oidcToken = await env.accessToken("kc-alice");
		expect((await app.request("/api/kit/auth/me", { headers: headers(oidcToken) })).status).toBe(401);
		expect((await onboard(app, oidcToken, { action: "skip" })).status).toBe(403);
		expect(env.fetchJwks).not.toHaveBeenCalled();
		expect((await requestCreateMember(app, "bob", "auto", "kc-bob")).status).toBe(400);

		const login = await app.request("/api/kit/auth/login", {
			method: "POST",
			headers: headers(),
			body: JSON.stringify({ username: "alice", password }),
		});
		expect(login.status).toBe(200);
		expect(await responseData(login)).toMatchObject({ member: { member_id: memberId } });
	});

	it("公开配置使用指定的用户管理页地址，保留独立的登录 issuer", async () => {
		const { open } = await fixture();
		const adminUsersUrl = "https://sso-admin.example.test/keycloak/admin/kit/console/#/kit/users";
		const app = await open("oidc", { KIT_KEYCLOAK_USERS_URL: adminUsersUrl });
		expect(await (await app.request("/api/config")).json()).toMatchObject({
			data: { auth: { oidc: { issuer, adminUsersUrl } } },
		});
	});

	it("创建时使用已绑定的 Keycloak 用户会回滚成员创建，改用其他用户可以重试", async () => {
		const { open } = await fixture();
		const app = await open("oidc");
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

	it("预绑定并切换至 OIDC 后，原成员的会话和限额仍按相同 ID 归属", async () => {
		const env = await fixture();
		const preflight = await env.open("member");
		const alice = await createPasswordMember(preflight, "alice");
		const bob = await createPasswordMember(preflight, "bob");
		expect((await bind(preflight, alice, "kc-alice", "test-auditor")).status).toBe(403);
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
		const oldToken = (await responseData<{ access_token: string }>(oldLogin)).access_token;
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
		const app = await env.open("oidc");
		const aliceToken = await env.accessToken("kc-alice");
		const bobToken = await env.accessToken("kc-bob");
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
		expect((await app.request("/api/admin/members", { headers: headers(aliceToken) })).status).toBe(403);
		expect((await app.request("/api/admin/members", { headers: headers(admin) })).status).toBe(200);
		expect(env.fetchJwks).toHaveBeenCalledTimes(1);
	});

	it("拒绝用途错误的令牌，退出或解绑立即收回访问和订阅", async () => {
		const env = await fixture();
		const app = await env.open("oidc");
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
			expect((await me(await env.accessToken("kc-alice", claims))).status).toBe(401);
		}
		const unbound = await me(await env.accessToken("unknown"));
		expect(unbound.status).toBe(403);
		expect(await unbound.json()).toMatchObject({ error: { details: { reason: "oidc_onboarding_required" } } });
		const catalog = env.services().catalog;
		await catalog.upsert({ slug: "assistant", display_name: "助手", remote_agent_id: "agent_mock" });
		await catalog.setStatus("assistant", "listed");
		const token = await env.accessToken("kc-alice");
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
		const fresh = await env.accessToken("kc-alice");
		const second = await openStream(fresh);
		expect((await app.request(bindingPath(alice), { method: "DELETE", headers: headers(admin) })).status).toBe(204);
		expect(await readUntil(second)).toContain('"code":"unauthorized"');
		expect((await me(fresh)).status).toBe(403);
		expect((await onboard(app, await env.accessToken("kc-alice"), { action: "skip" })).status).toBe(403);
		expect((await bind(app, alice, "kc-alice")).status).toBe(200);
		expect((await me(fresh)).status).toBe(401);
		vi.setSystemTime(Date.now() + 2000);
		expect((await me(await env.accessToken("kc-alice"))).status).toBe(200);
		expect((await env.services().audit.list()).map(({ action, target }) => [action, target])).toEqual([
			["members.oidc.bind", alice],
			["members.oidc.unbind", alice],
			["members.oidc.bind", alice],
		]);
	});
});
