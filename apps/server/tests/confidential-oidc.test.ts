import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { afterEach, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.ts";
import { KitAdminSessionsEntity } from "../src/entity/tables/kit-admin-sessions.entity.ts";
import { KitMembersEntity } from "../src/entity/tables/kit-members.entity.ts";
import { KitOidcLoginFlowsEntity } from "../src/entity/tables/kit-oidc-login-flows.entity.ts";
import { KitOidcMemberBindingsEntity } from "../src/entity/tables/kit-oidc-member-bindings.entity.ts";
import { ConfidentialOidcService } from "../src/service/shared/confidential-oidc.ts";
import { openDatabaseConnection } from "../src/store/connect.ts";
import { createTestApp } from "./helpers/http.ts";
import { createKitServices } from "./helpers/services.ts";

const origin = "https://employee.example.test";
const redirect = `${origin}/web/`;
const consoleOrigin = "https://console.example.test";
const consoleRedirect = `${consoleOrigin}/sign-in`;
const adminGroup = "/kit/admins";
const userGroup = "/kit/users";
const sessionCookieName = "kit_fixture_session";
const groupEnv = {
	KIT_OIDC_ADMIN_GROUP: adminGroup,
	KIT_OIDC_USER_GROUP: userGroup,
	KIT_OIDC_ADMIN_REDIRECT_URI: consoleRedirect,
	KIT_CORS_ORIGINS: [origin, consoleOrigin].join(","),
	KIT_SESSION_COOKIE_NAME: sessionCookieName,
	ADMIN_TOKEN: "test-api-admin",
};
const issuer = "https://sso.example.test/realms/test";
const clientId = "kit-web";
const secret = "fixture: % + ~";
const wrongSecret = "previous secret";
const urls = { mysql: process.env.KIT_TEST_MYSQL_URL, postgres: process.env.KIT_TEST_POSTGRES_URL };
const hour = 60 * 60 * 1000;
const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

async function fixture(driver: "mysql" | "postgres" | "sqlite" = "sqlite", parEnabled = false, env = {}) {
	const dir = mkdtempSync(join(tmpdir(), "kit-confidential-oidc-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	const config = loadConfig({
		KIT_AUTH_MODE: "oidc",
		KIT_GATEWAY: "mock",
		KIT_DATA_DIR: dir,
		KIT_OIDC_CLIENT_TYPE: "confidential",
		KIT_OIDC_CLIENT_ID: clientId,
		KIT_OIDC_ISSUER: issuer,
		KIT_OIDC_AUDIENCE: "kit-api",
		KIT_OIDC_CLIENT_SECRET: secret,
		KIT_OIDC_REDIRECT_URIS: redirect,
		KIT_OIDC_PAR_ENABLED: String(parEnabled),
		...(driver === "sqlite" ? {} : { KIT_DB_DRIVER: driver, KIT_DATABASE_URL: urls[driver] }),
		...env,
	});
	const { oidc } = config;
	if (oidc?.clientType !== "confidential") throw Error("fixture missing confidential client");
	// 老部署场景显式模拟服务启动已验证的 A 批次标记，新增场景另行测试。
	if (oidc.groups?.admin && oidc.groups.user && oidc.groups.adminRedirectUri) oidc.legacyDualGroup = true;
	const store = await openDatabaseConnection(config);
	const services = createKitServices(config, store);
	cleanup.push(services.close);
	const other = driver === "sqlite" ? store : await openDatabaseConnection(config);
	const second = createKitServices(config, other);
	if (store !== other) cleanup.push(second.close);
	const flows = services.confidentialOidc;
	const next = second.confidentialOidc;
	const previous = new ConfidentialOidcService(
		{ ...config, oidc: { ...oidc, clientSecret: wrongSecret } },
		store,
		services.oidcAuthService,
		services.adminSessions,
	);
	const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
	const jwk = { ...(await exportJWK(publicKey)), kid: "kit", alg: "RS256" };
	const subject = randomUUID();
	const claims = { iss: issuer, sub: subject, azp: clientId, aud: "kit-api", typ: "Bearer", sid: randomUUID() };
	const credentials = { username: `test-${subject.slice(0, 16)}`, password: "Kit!2026FixtureTest" };
	const sign = (overrides: JWTPayload = {}) => {
		const issued = Math.floor(Date.now() / 1000);
		return new SignJWT({
			...claims,
			preferred_username: credentials.username,
			jti: randomUUID(),
			iat: issued,
			exp: issued + 300,
			...overrides,
		})
			.setProtectedHeader({ alg: "RS256", kid: "kit" })
			.sign(privateKey);
	};
	const signIdToken = (nonce: string | undefined, overrides: JWTPayload = {}) =>
		sign({ aud: clientId, typ: "ID", nonce, ...overrides });
	let token = await sign();
	const grants: URLSearchParams[] = [];
	const refreshToken = randomUUID();
	const noncesByCode = new Map<string, string>();
	const idTokenOverrides = new Map<string, string | undefined>();
	const userInfo = vi.fn(async (_init?: RequestInit) => Response.json({ sub: subject }));
	const serviceToken = randomUUID();
	const adminDirectory = {
		enabled: true,
		userStatus: 200,
		groups: [adminGroup],
		groupsStatus: 200,
		adminApiScope: true,
	};
	const serviceScopes: Array<string | null> = [];
	const groupsLookup = vi.fn(() =>
		Response.json(
			adminDirectory.groups.map((path) => ({ path })),
			{ status: adminDirectory.groupsStatus },
		),
	);
	const adminUserUrl = `${oidc.adminApiUrl}/users/${subject}`;
	const request = globalThis.fetch;
	const serviceGrant = (scope: string | null) => {
		serviceScopes.push(scope);
		if (scope && !adminDirectory.adminApiScope) return Response.json({ error: "invalid_scope" }, { status: 400 });
		return Response.json({ access_token: serviceToken, expires_in: 60 });
	};
	const tokenEndpoint = async (init?: RequestInit) => {
		expect(init?.redirect).toBe("error");
		const body = init?.body as URLSearchParams;
		const grantType = body.get("grant_type");
		if (grantType !== "client_credentials") grants.push(body);
		const basic = new Headers(init?.headers).get("authorization");
		// 预期 OAuth form 编码后再 Basic，覆盖保留字符及密钥中的空格。
		if (basic !== `Basic ${Buffer.from("kit-web:fixture%3A+%25+%2B+%7E").toString("base64")}`)
			return Response.json(
				{ error: "invalid_client", error_description: `upstream detail ${secret}` },
				{ status: 401 },
			);
		if (grantType === "client_credentials") return serviceGrant(body.get("scope"));
		if (grantType === "refresh_token") {
			if (body.get("refresh_token") !== refreshToken) return Response.json({ error: "invalid_grant" }, { status: 400 });
			return Response.json({ access_token: await sign() });
		}
		const code = body.get("code")!;
		const nonce = noncesByCode.get(code);
		if (!nonce) throw Error("fixture should record the nonce from the authorization request");
		const idToken = idTokenOverrides.has(code) ? idTokenOverrides.get(code) : await signIdToken(nonce);
		return Response.json({ access_token: token, id_token: idToken, refresh_token: refreshToken });
	};
	const upstream = async (url: URL, init?: RequestInit) => {
		if (url.href === `${issuer}/protocol/openid-connect/certs`) return Response.json({ keys: [jwk] });
		if (url.href === `${issuer}/protocol/openid-connect/userinfo`) return userInfo(init);
		if (url.href === `${issuer}/protocol/openid-connect/token`) return tokenEndpoint(init);
		expect([adminUserUrl, `${adminUserUrl}/groups`]).toContain(url.href);
		expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${serviceToken}`);
		expect(init?.redirect).toBe("error");
		return url.href === adminUserUrl
			? Response.json({ id: subject, enabled: adminDirectory.enabled }, { status: adminDirectory.userStatus })
			: groupsLookup();
	};
	vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : input);
		return url.origin === new URL(issuer).origin || url.origin === new URL(oidc.adminApiUrl).origin
			? upstream(url, init)
			: request(input, init);
	});
	const issueCode = <T extends { state: string }>(flow: T, nonce: string | null, redirectUri = redirect) => {
		if (!nonce) throw Error("fixture should see a nonce in the authorization request");
		const input = { state: flow.state, redirect_uri: redirectUri, code: randomUUID() };
		noncesByCode.set(input.code, nonce);
		return { ...flow, input, nonce };
	};
	const newCode = async (service = flows) => {
		const flow = await service.start(origin, redirect);
		return issueCode(flow, new URL(flow.authorizationUrl).searchParams.get("nonce"));
	};
	const adminLogin = async () => {
		token = await sign({ groups: [adminGroup] });
		const flow = await flows.start(consoleOrigin, consoleRedirect, "admin");
		const callback = issueCode(flow, new URL(flow.authorizationUrl).searchParams.get("nonce"), consoleRedirect);
		return flows.completeAdmin(consoleOrigin, flow.flowCookie, callback.input);
	};
	return {
		config,
		services,
		otherAdminSessions: second.adminSessions,
		flows,
		next,
		previous,
		adminDirectory,
		serviceScopes,
		adminLogin,
		groupsLookup,
		store,
		credentials,
		subject,
		grants,
		newCode,
		issueCode,
		refreshToken,
		sign,
		signIdToken,
		userInfo,
		overrideIdToken: (code: string, value: string | undefined) => idTokenOverrides.set(code, value),
		setToken: (value: string) => {
			token = value;
		},
	};
}

it("共用 Client 按签名 Group 隔离员工和管理员登录，员工密码仍可用", async () => {
	const f = await fixture("sqlite", false, groupEnv);
	const createAdminCode = async () => {
		const flow = await f.flows.start(consoleOrigin, consoleRedirect, "admin");
		return f.issueCode(flow, new URL(flow.authorizationUrl).searchParams.get("nonce"), consoleRedirect);
	};
	await expect(f.flows.start(consoleOrigin, redirect, "admin")).rejects.toMatchObject({ code: "invalid_request" });
	for (const groups of [[userGroup], [adminGroup, 42], [`${adminGroup}/nested`], [], undefined]) {
		f.setToken(await f.sign({ groups }));
		const flow = await createAdminCode();
		await expect(f.next.completeAdmin(consoleOrigin, flow.flowCookie, flow.input)).rejects.toMatchObject({
			code: "forbidden",
			details: { reason: "oidc_admin_group_required" },
		});
	}
	for (const groups of [[adminGroup], ["/other-group"], [userGroup, 42]]) {
		f.setToken(await f.sign({ groups }));
		const member = await f.newCode();
		await expect(f.next.complete(origin, member.flowCookie, member.input)).rejects.toMatchObject({
			code: "forbidden",
			details: { reason: "oidc_user_group_required" },
		});
	}
	f.setToken(await f.sign({ groups: [adminGroup] }));
	const admin = await createAdminCode();
	await expect(
		f.next.complete(origin, admin.flowCookie, { ...admin.input, redirect_uri: redirect }),
	).rejects.toMatchObject({ code: "unauthorized" });
	const issued = await f.next.completeAdmin(consoleOrigin, admin.flowCookie, admin.input);
	expect(issued.view).toMatchObject({ role: "admin", subject: /^admin:oidc:[0-9a-f]{64}$/ });
	expect(f.userInfo).not.toHaveBeenCalled();
	await expect(f.flows.completeAdmin(consoleOrigin, admin.flowCookie, admin.input)).rejects.toMatchObject({
		code: "unauthorized",
	});

	for (const groups of [[userGroup], [userGroup, adminGroup]]) {
		f.setToken(await f.sign({ groups }));
		const employee = await f.newCode();
		await expect(f.next.complete(origin, employee.flowCookie, employee.input)).resolves.toMatchObject({
			status: "onboarding",
		});
	}
	await f.services.members.create(
		{
			...f.credentials,
			display_name: "双组成员",
			auth_type: "local",
			password_mode: "custom",
		},
		"admin:fixture",
	);
	await expect(f.services.memberAuth.login(f.credentials, "cookie")).resolves.toMatchObject({
		view: { member: { username: f.credentials.username } },
	});
});

it("主动关联在换码后再次验证原员工会话，失效不落绑定", async () => {
	const f = await fixture();
	const { member } = await f.services.members.create(
		{ ...f.credentials, display_name: "员工", password_mode: "custom" },
		"admin:fixture",
	);
	const auth = f.services.memberAuth;
	const attempt = async (revoke: boolean) => {
		const issued = await auth.login(f.credentials, "cookie");
		const { session } = await auth.resolve(issued.sessionToken, { transport: "cookie", passwordLogin: true });
		const flow = await f.newCode();
		if (revoke) await auth.logout(issued.sessionToken);
		return f.next.complete(origin, flow.flowCookie, flow.input, session);
	};
	await expect(attempt(true)).rejects.toMatchObject({ code: "unauthorized" });
	expect(await f.services.oidcAuthService.getBinding(member.member_id)).toBeNull();
	await expect(attempt(false)).resolves.toMatchObject({
		status: "authenticated",
		session: { view: { member: { member_id: member.member_id, oidc_bound: true } } },
	});
});

it("关闭密码时企业登录先校验员工组，再直接签发无密码成员会话", async () => {
	const f = await fixture("sqlite", false, {
		KIT_MEMBER_PASSWORD_LOGIN_ENABLED: "false",
		KIT_OIDC_USER_GROUP: userGroup,
	});
	const complete = async () => {
		const flow = await f.newCode();
		return f.next.complete(origin, flow.flowCookie, flow.input);
	};
	await expect(complete()).rejects.toMatchObject({ code: "forbidden" });
	expect(await f.store.read((m) => m.count(KitMembersEntity))).toBe(0);
	f.setToken(await f.sign({ groups: [userGroup] }));
	await expect(complete()).resolves.toMatchObject({
		status: "authenticated",
		session: { view: { member: { has_password: false, oidc_bound: true } } },
	});
});

it("无组账号可绑定旧员工，空 groups 的令牌沿用原成员登录", async () => {
	const f = await fixture("sqlite", false, groupEnv);
	const { member } = await f.services.members.create(
		{ ...f.credentials, display_name: "旧员工", auth_type: "local", password_mode: "custom" },
		"admin:fixture",
	);
	const login = await f.newCode();
	await expect(f.flows.complete(origin, login.flowCookie, login.input)).resolves.toMatchObject({
		status: "onboarding",
	});
	const bound = await f.next.onboard(origin, login.flowCookie, { action: "bind", ...f.credentials }, login.state);
	expect(bound.view.member.member_id).toBe(member.member_id);

	f.setToken(await f.sign({ groups: [] }));
	const next = await f.newCode();
	await expect(f.next.complete(origin, next.flowCookie, next.input)).resolves.toMatchObject({
		status: "authenticated",
		session: { view: { member: { member_id: member.member_id } } },
	});
});

it("管理员会话写入失败时回滚账号和绑定", async () => {
	const f = await fixture("sqlite", false, groupEnv);
	const failure = new Error("fixture admin session write failure");
	const issue = vi.spyOn(f.services.adminSessions, "issue").mockRejectedValueOnce(failure);
	await expect(f.adminLogin()).rejects.toBe(failure);
	issue.mockRestore();
	expect(await f.store.read((m) => m.countBy(KitMembersEntity, { type: "admin" }))).toBe(0);
	expect(await f.store.read((m) => m.countBy(KitOidcMemberBindingsEntity, { type: "admin" }))).toBe(0);
});

for (const driver of ["sqlite", "mysql", "postgres"] as const) {
	it.skipIf(driver !== "sqlite" && !urls[driver])(
		`${driver} 管理员并发首次登录只建档一次，员工绑定及会话独立`,
		async () => {
			const f = await fixture(driver, false, groupEnv);
			const bindings = () =>
				f.store.read((manager) =>
					manager.find(KitOidcMemberBindingsEntity, { where: { subject: f.subject }, order: { type: "ASC" } }),
				);
			f.setToken(await f.sign({ groups: [userGroup] }));
			const denied = await f.flows.start(consoleOrigin, consoleRedirect, "admin");
			const rejected = f.issueCode(denied, new URL(denied.authorizationUrl).searchParams.get("nonce"), consoleRedirect);
			await expect(f.flows.completeAdmin(consoleOrigin, rejected.flowCookie, rejected.input)).rejects.toMatchObject({
				code: "forbidden",
			});
			expect(await bindings()).toEqual([]);

			f.setToken(await f.sign({ groups: [adminGroup, userGroup] }));
			const loginAdmin = async (service: ConfidentialOidcService) => {
				const flow = await service.start(consoleOrigin, consoleRedirect, "admin");
				const code = f.issueCode(flow, new URL(flow.authorizationUrl).searchParams.get("nonce"), consoleRedirect);
				f.overrideIdToken(code.input.code, await f.signIdToken(code.nonce, { name: "企业管理员" }));
				return service.completeAdmin(consoleOrigin, code.flowCookie, code.input);
			};
			const [first, second] = await Promise.all([loginAdmin(f.flows), loginAdmin(f.next)]);
			expect(first.view.subject).toBe(second.view.subject);
			expect(first.token).not.toBe(second.token);
			const adminBinding = (await bindings())[0]!;
			const adminMemberId = adminBinding.member_id!;
			expect(adminMemberId).toMatch(/^member_[0-9a-f-]{36}$/);
			expect(await f.store.read((m) => m.findBy(KitMembersEntity, { username: f.credentials.username }))).toMatchObject(
				[
					{
						member_id: adminMemberId,
						type: "admin",
						display_name: "企业管理员",
						auth_type: "oidc",
						password_hash: null,
					},
				],
			);
			await expect(f.services.members.get(adminMemberId)).rejects.toMatchObject({ code: "not_found" });
			await expect(f.services.members.list({ limit: 10, search: f.credentials.username })).resolves.toEqual({
				data: [],
			});
			const group = await f.services.groups.create({ name: `group-${f.subject}` }, first.view.subject);
			await expect(
				f.services.groups.updateGroupMembers(
					group.group_id,
					{ add_member_ids: [adminMemberId], remove_member_ids: [] },
					first.view.subject,
				),
			).rejects.toMatchObject({ code: "not_found" });

			const { member } = await f.services.members.create(
				{ ...f.credentials, display_name: "员工", auth_type: "local", password_mode: "custom" },
				first.view.subject,
			);
			const flow = await f.newCode();
			await expect(f.next.complete(origin, flow.flowCookie, flow.input)).resolves.toMatchObject({
				status: "onboarding",
			});
			const employee = await f.next.onboard(origin, flow.flowCookie, { action: "bind", ...f.credentials }, flow.state);
			expect(employee.view.member.member_id).toBe(member.member_id);
			expect(await bindings()).toMatchObject([
				{ subject_key: adminBinding.subject_key, type: "admin", member_id: adminMemberId },
				{ subject_key: adminBinding.subject_key, type: "member", member_id: member.member_id },
			]);
			const access = { transport: "cookie" as const, passwordLogin: true, oidcIssuer: issuer };
			await expect(f.services.memberAuth.resolve(employee.sessionToken, access)).resolves.toMatchObject({
				view: { member: { member_id: member.member_id } },
			});
			await f.services.oidcAuthService.unbind(member.member_id, first.view.subject);
			await expect(f.services.memberAuth.resolve(employee.sessionToken, access)).rejects.toMatchObject({
				code: "unauthorized",
			});
			await expect(f.services.adminSessions.resolve(first.token)).resolves.toMatchObject({
				identity: { subject: first.view.subject, role: "admin" },
			});
			const latest = await f.adminLogin();
			expect(latest.view.subject).toBe(first.view.subject);
			expect(await bindings()).toMatchObject([
				{ type: "admin", member_id: adminMemberId },
				{ type: "member", member_id: null },
			]);
		},
	);
}

it("管理 Cookie 可恢复且与员工和旧标签页隔离，退出撤销访问", async () => {
	const startedAt = Date.now();
	vi.setSystemTime(startedAt);
	const f = await fixture("sqlite", false, groupEnv);
	const app = createTestApp(f.services);
	const base = "/api/admin/auth";
	const browser = { origin: consoleOrigin, "x-kit-session": "cookie" };
	const accessExpiration = Math.floor(Date.now() / 1000) + 300;
	f.setToken(await f.sign({ groups: [adminGroup], exp: accessExpiration }));
	const start = await app.request(`${base}/oidc/start`, {
		method: "POST",
		headers: { ...browser, "content-type": "application/json" },
		body: JSON.stringify({ redirect_uri: consoleRedirect }),
	});
	expect(start.status).toBe(200);
	const flowCookie = start.headers.getSetCookie()[0]!;
	expect(flowCookie).toContain("Path=/api/admin/auth/oidc; HttpOnly");
	const { data } = (await start.json()) as { data: { state: string; authorization_url: string } };
	const flow = f.issueCode(data, new URL(data.authorization_url).searchParams.get("nonce"), consoleRedirect);
	const complete = await app.request(`${base}/oidc/complete`, {
		method: "POST",
		headers: { ...browser, "content-type": "application/json", cookie: flowCookie.split(";")[0]! },
		body: JSON.stringify(flow.input),
	});
	expect(complete.status).toBe(200);
	const sessionCookie = complete.headers.getSetCookie().find((cookie) => cookie.includes("Path=/api/admin;"))!;
	expect(sessionCookie).toContain("Path=/api/admin; HttpOnly");
	expect(sessionCookie).toContain(`Expires=${new Date(startedAt + 7 * 24 * hour).toUTCString()}`);
	const cookie = sessionCookie.split(";")[0]!;
	const identity = (await complete.json()) as { data: { expires_at: string; session_id: string; subject: string } };
	expect(identity.data.expires_at).toBe(new Date(startedAt + 12 * hour).toISOString());
	expect(JSON.stringify(identity)).not.toContain(cookie.slice(cookie.indexOf("=") + 1));
	const headers = { ...browser, cookie, "x-kit-session-id": identity.data.session_id };
	expect(await (await app.request("/api/admin/identity", { headers: { ...browser, cookie } })).json()).toEqual(
		identity,
	);
	expect((await app.request("/api/admin/operations", { headers: { ...browser, cookie } })).status).toBe(401);
	expect((await app.request("/api/admin/operations", { headers })).status).toBe(200);
	expect((await app.request("/api/kit/auth/me", { headers: { ...headers, origin } })).status).toBe(401);

	const migration = { legacy_subject: "admin:admin:abcdef01" };
	const migrationHeaders = { ...headers, "content-type": "application/json" };
	const planned = await app.request("/api/admin/legacy-ownership/plan", {
		method: "POST",
		headers: migrationHeaders,
		body: JSON.stringify(migration),
	});
	expect(planned.status).toBe(200);
	const { data: preview } = (await planned.json()) as {
		data: { admin_subject: string; plan_id: string; confirm_token: string };
	};
	expect(preview.admin_subject).toBe(identity.data.subject);
	const applyMigration = () =>
		app.request("/api/admin/legacy-ownership/apply", {
			method: "POST",
			headers: migrationHeaders,
			body: JSON.stringify({ ...migration, plan_id: preview.plan_id, confirm_token: preview.confirm_token }),
		});
	f.adminDirectory.groups = [userGroup];
	expect((await applyMigration()).status).toBe(403);
	f.adminDirectory.groups = [adminGroup];
	const applied = await applyMigration();
	expect(applied.status).toBe(200);
	expect(await applied.json()).toMatchObject({ data: { ...migration, admin_subject: identity.data.subject } });

	expect(
		(
			await app.request(`${base}/logout`, {
				method: "POST",
				headers: { ...headers, origin: "https://other.example.test" },
			})
		).status,
	).toBe(403);
	expect(
		(await app.request(`${base}/logout`, { method: "POST", headers: { ...headers, "x-kit-session-id": "older-tab" } }))
			.status,
	).toBe(401);
	const active = await f.services.adminSessions.resolve(cookie.slice(cookie.indexOf("=") + 1));
	const grant = await f.services.adminSessions.bindStream(active);
	try {
		expect((await app.request(`${base}/logout`, { method: "POST", headers })).status).toBe(204);
		expect(grant.signal.aborted).toBe(true);
		expect((await app.request("/api/admin/identity", { headers })).status).toBe(401);
	} finally {
		grant.close();
	}
	expect(
		await (await app.request("/api/admin/identity", { headers: { authorization: "Bearer test-api-admin" } })).json(),
	).toEqual({ data: { role: "admin", subject: expect.stringMatching(/^admin:admin:/) } });

	const next = await f.flows.start(consoleOrigin, consoleRedirect, "admin");
	const params = new URL(next.authorizationUrl).searchParams;
	expect(params.get("prompt")).toBe("login");
	const callback = f.issueCode(next, params.get("nonce"), consoleRedirect);
	const issued = await f.flows.completeAdmin(consoleOrigin, next.flowCookie, callback.input);
	vi.setSystemTime(new Date(accessExpiration * 1000));
	const activeHeaders = {
		...browser,
		cookie: `${cookie.split("=")[0]}=${issued.token}`,
		"x-kit-session-id": issued.view.session_id,
	};
	const activity = (headers: Record<string, string>) => app.request(`${base}/activity`, { method: "POST", headers });
	expect((await activity({ ...activeHeaders, "x-kit-session-id": identity.data.session_id })).status).toBe(401);
	expect((await activity({ ...activeHeaders, origin: "https://other.example.test" })).status).toBe(403);
	const renewed = await activity(activeHeaders);
	expect(renewed.status).toBe(200);
	expect(renewed.headers.getSetCookie()).toEqual([]);
	expect(await renewed.json()).toEqual({
		data: { ...issued.view, expires_at: new Date(accessExpiration * 1000 + 12 * hour).toISOString() },
	});
});

it("显式指定的接手账号须在预览和确认时拥有管理员资格，复核失败保留草稿和确认令牌", async () => {
	const f = await fixture("sqlite", false, groupEnv);
	const app = createTestApp(f.services);
	const drafts = f.services.resourceDrafts;
	const legacy = "admin:admin:abcdef01";
	const draft = await drafts.create(legacy, randomUUID());
	const migration = { legacy_subject: legacy, keycloak_sub: f.subject };
	const request = (action: "plan" | "apply", body: object) =>
		app.request(`/api/admin/legacy-ownership/${action}`, {
			method: "POST",
			headers: { authorization: `Bearer ${groupEnv.ADMIN_TOKEN}`, "content-type": "application/json" },
			body: JSON.stringify(body),
		});

	f.adminDirectory.userStatus = 404;
	expect((await request("plan", migration)).status).toBe(403);
	f.adminDirectory.userStatus = 200;
	f.adminDirectory.enabled = false;
	expect((await request("plan", migration)).status).toBe(403);
	f.adminDirectory.enabled = true;
	const planned = await request("plan", migration);
	expect(planned.status).toBe(200);
	const { data: plan } = (await planned.json()) as {
		data: { admin_subject: string; plan_id: string; confirm_token: string };
	};
	const confirmation = { ...migration, plan_id: plan.plan_id, confirm_token: plan.confirm_token };

	f.adminDirectory.groups = [userGroup];
	expect((await request("apply", confirmation)).status).toBe(403);
	f.adminDirectory.groups = [adminGroup];
	f.adminDirectory.groupsStatus = 503;
	const unavailable = await request("apply", confirmation);
	expect(unavailable.status).toBe(502);
	expect(await unavailable.json()).toMatchObject({
		error: { code: "provider_error", retryable: true, details: { reason: "oidc_admin_authorization_unavailable" } },
	});
	await expect(drafts.get(draft.draft_id, legacy)).resolves.toMatchObject({ draft_id: draft.draft_id });

	f.adminDirectory.groupsStatus = 200;
	expect((await request("apply", confirmation)).status).toBe(200);
	await expect(drafts.get(draft.draft_id, plan.admin_subject)).resolves.toMatchObject({ draft_id: draft.draft_id });
});

it.each([
	{ name: "移除管理组", directory: { groups: ["/another/admins", "/kit/admins/nested", userGroup] } },
	{ name: "停用用户", directory: { enabled: false } },
	{ name: "删除用户", directory: { userStatus: 404 } },
])("$name 后拒绝现有管理请求、续期和登录，并关闭已开的空闲流", async ({ directory }) => {
	const f = await fixture("sqlite", false, groupEnv);
	const app = createTestApp(f.services);
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	const issued = await f.adminLogin();
	expect(f.serviceScopes).toEqual(["kc-admin-api"]);
	const headers = {
		origin: consoleOrigin,
		"x-kit-session": "cookie",
		"x-kit-session-id": issued.view.session_id,
		cookie: `${sessionCookieName}_admin=${issued.token}`,
	};
	const session = await f.services.adminSessions.resolve(issued.token);
	const stream = await f.otherAdminSessions.bindStream(session);
	try {
		Object.assign(f.adminDirectory, directory);
		await vi.advanceTimersByTimeAsync(59_999);
		expect(stream.signal.aborted).toBe(false);
		expect(f.groupsLookup).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		await vi.waitFor(() => expect(stream.signal.aborted).toBe(true));
		expect((await app.request("/api/admin/operations", { headers })).status).toBe(401);
		expect((await app.request("/api/admin/auth/activity", { headers, method: "POST" })).status).toBe(401);
		await expect(f.adminLogin()).rejects.toMatchObject({ code: "forbidden" });
	} finally {
		stream.close();
	}
	Object.assign(f.adminDirectory, { enabled: true, groups: [adminGroup], userStatus: 200 });
	await expect(f.services.adminSessions.resolve(issued.token)).rejects.toMatchObject({ code: "unauthorized" });
});

it("Keycloak 暂时无法复核时拒绝管理访问，恢复后可续用原会话且故障期间仍可主动退出", async () => {
	const f = await fixture("sqlite", false, {
		...groupEnv,
		KIT_KEYCLOAK_ADMIN_API_URL: "https://admin.example.test/auth/admin/realms/test/",
	});
	f.adminDirectory.adminApiScope = false;
	const app = createTestApp(f.services);
	const issued = await f.adminLogin();
	expect(f.serviceScopes).toEqual(["kc-admin-api", null]);
	const headers = {
		origin: consoleOrigin,
		"x-kit-session": "cookie",
		"x-kit-session-id": issued.view.session_id,
		cookie: `${sessionCookieName}_admin=${issued.token}`,
	};
	vi.setSystemTime(Date.now() + 60_000);
	f.adminDirectory.groupsStatus = 503;
	const failure = await app.request("/api/admin/operations", { headers });
	expect(failure.status).toBe(502);
	expect(await failure.json()).toMatchObject({
		error: {
			code: "provider_error",
			retryable: true,
			details: { reason: "oidc_admin_authorization_unavailable" },
		},
	});
	f.adminDirectory.groupsStatus = 200;
	expect((await app.request("/api/admin/operations", { headers })).status).toBe(200);
	vi.setSystemTime(Date.now() + 60_000);
	f.adminDirectory.groupsStatus = 503;
	expect((await app.request("/api/admin/auth/logout", { headers, method: "POST" })).status).toBe(204);
	expect((await app.request("/api/admin/identity", { headers })).status).toBe(401);
});

for (const driver of ["sqlite", "mysql", "postgres"] as const) {
	it.skipIf(driver !== "sqlite" && !urls[driver])(
		`${driver} 管理员活跃会话可续期，空闲 12 小时或满 7 天后结束`,
		async () => {
			const startedAt = Date.now();
			vi.setSystemTime(startedAt);
			const f = await fixture(driver, false, groupEnv);
			const { adminSessions, oidcAuthService } = f.services;
			const proof = await oidcAuthService.requireToken(await f.sign({ groups: [adminGroup] }));
			const authorization = await adminSessions.authorizeLogin(proof);
			const [active, idle, legacy] = await oidcAuthService.withAdminBinding(
				proof,
				async (binding) =>
					[
						await adminSessions.issue(authorization, binding),
						await adminSessions.issue(authorization, binding),
						await adminSessions.issue(authorization, binding),
					] as const,
			);
			const legacySession = await adminSessions.resolve(legacy.token);
			await f.store.write((manager) =>
				manager.update(
					KitAdminSessionsEntity,
					{ token_hash: legacySession.tokenHash },
					{ keycloak_sub: null, authorization_expires_at: null },
				),
			);
			await expect(f.otherAdminSessions.activity(legacySession)).rejects.toMatchObject({ code: "unauthorized" });
			await expect(f.otherAdminSessions.resolve(legacy.token)).rejects.toMatchObject({ code: "unauthorized" });

			const session = await adminSessions.resolve(active.token);
			const grant = await adminSessions.bindStream(session);
			try {
				vi.setSystemTime(startedAt + 11 * hour);
				await expect(adminSessions.resolve(idle.token)).resolves.toMatchObject({ expiresAt: idle.view.expires_at });
				expect((await f.otherAdminSessions.activity(session)).expires_at).toBe(
					new Date(startedAt + 23 * hour).toISOString(),
				);
				vi.setSystemTime(startedAt + 12 * hour);
				await expect(adminSessions.resolve(idle.token)).rejects.toMatchObject({ code: "unauthorized" });
				await expect(grant.assertActive()).resolves.toBeUndefined();
				const absolute = startedAt + 7 * 24 * hour;
				for (let hours = 22; hours < 7 * 24; hours += 11) {
					vi.setSystemTime(startedAt + hours * hour);
					const renewed = await f.otherAdminSessions.activity(session);
					expect(renewed.expires_at).toBe(new Date(Math.min(absolute, Date.now() + 12 * hour)).toISOString());
				}
				vi.setSystemTime(absolute);
				await expect(f.otherAdminSessions.activity(session)).rejects.toMatchObject({ code: "unauthorized" });
				await expect(grant.assertActive()).rejects.toMatchObject({ code: "unauthorized" });
			} finally {
				grant.close();
			}
		},
	);
}

function createInput(username: string) {
	const password = "Kit!2026FixtureTest";
	return { action: "create" as const, username, password, confirm_password: password };
}

it("首次建号优先使用 ID Token，缺失的字段由同一身份的 UserInfo 补齐", async () => {
	const f = await fixture();
	const accessToken = await f.sign({
		preferred_username: "access-user",
		name: "Access Token 姓名",
		email: "access@example.test",
		email_verified: true,
	});
	f.setToken(accessToken);
	const flow = await f.newCode();
	const idToken = await f.signIdToken(flow.nonce, { preferred_username: "id-user" });
	f.overrideIdToken(flow.input.code, idToken);
	f.userInfo.mockResolvedValueOnce(
		Response.json({
			sub: f.subject,
			preferred_username: "userinfo-user",
			name: "企业姓名",
			email: "work@example.test",
			email_verified: true,
			picture: "https://unexpected.example.test/unused",
		}),
	);
	expect(await f.flows.complete(origin, flow.flowCookie, flow.input)).toMatchObject({ status: "onboarding" });
	expect(f.userInfo).toHaveBeenCalledOnce();
	const request = f.userInfo.mock.calls[0]?.[0];
	expect(request?.redirect).toBe("error");
	expect(new Headers(request?.headers).get("authorization")).toBe(`Bearer ${accessToken}`);
	const pending = await f.store.read((manager) =>
		manager.findOneByOrFail(KitOidcLoginFlowsEntity, { stage: "onboarding" }),
	);
	for (const hidden of [accessToken, idToken, "https://unexpected.example.test/unused"]) {
		expect(pending.proof_json).not.toContain(hidden);
	}
	const result = await f.next.onboard(origin, flow.flowCookie, createInput("id-user"), flow.state);
	expect(result.view.member).toMatchObject({
		auth_type: "local",
		username: "id-user",
		display_name: "企业姓名",
		email: "work@example.test",
	});
});

it("ID Token 资料齐全时直接用于新账号", async () => {
	const f = await fixture();
	const flow = await f.newCode();
	f.overrideIdToken(
		flow.input.code,
		await f.signIdToken(flow.nonce, {
			preferred_username: "complete-profile",
			name: "身份令牌姓名",
			email: "id@example.test",
			email_verified: true,
		}),
	);
	expect(await f.flows.complete(origin, flow.flowCookie, flow.input)).toMatchObject({ status: "onboarding" });
	const result = await f.next.onboard(origin, flow.flowCookie, createInput("complete-profile"), flow.state);
	expect(result.view.member).toMatchObject({
		username: "complete-profile",
		display_name: "身份令牌姓名",
		email: "id@example.test",
	});
	expect(f.userInfo).not.toHaveBeenCalled();
});

it.each(["subject-mismatch", "unavailable", "unverified-email"] as const)(
	"UserInfo 缺少可信字段时仍可使用已有资料建号 (%s)",
	async (failure) => {
		const f = await fixture();
		f.setToken(await f.sign({ name: "访问令牌姓名" }));
		const flow = await f.newCode();
		if (failure === "unavailable") {
			f.userInfo.mockRejectedValueOnce(new Error("fixture unavailable"));
		} else {
			f.userInfo.mockResolvedValueOnce(
				Response.json({
					sub: failure === "subject-mismatch" ? randomUUID() : f.subject,
					name: "UserInfo 姓名",
					email: "unchecked@example.test",
					email_verified: failure === "subject-mismatch",
				}),
			);
		}
		expect(await f.flows.complete(origin, flow.flowCookie, flow.input)).toMatchObject({ status: "onboarding" });
		const result = await f.next.onboard(origin, flow.flowCookie, createInput(f.credentials.username), flow.state);
		expect(result.view.member.display_name).toBe(failure === "unverified-email" ? "UserInfo 姓名" : "访问令牌姓名");
		expect(result.view.member.email).toBeUndefined();
		expect(f.userInfo).toHaveBeenCalledOnce();
	},
);

it("PAR 只向配置的 Realm 推送授权参数，并用同次 PKCE 和网页回调换票", async () => {
	const f = await fixture("sqlite", true);
	const originalFetch = globalThis.fetch;
	const parEndpoint = `${issuer}/protocol/openid-connect/ext/par/request`;
	const requestUri = "urn:ietf:params:oauth:request_uri:test-reference";
	const pushed: URLSearchParams[] = [];
	let discoveredEndpoint = "https://elsewhere.example.test/par";
	const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		const headers = new Headers(init?.headers);
		switch (String(input)) {
			case `${issuer}/.well-known/openid-configuration`:
				expect(init?.redirect).toBe("error");
				expect(headers.has("authorization")).toBe(false);
				return Response.json({ issuer, pushed_authorization_request_endpoint: discoveredEndpoint });
			case parEndpoint:
				expect(init?.redirect).toBe("error");
				expect(init?.method).toBe("POST");
				if (
					headers.get("authorization") !== `Basic ${Buffer.from("kit-web:fixture%3A+%25+%2B+%7E").toString("base64")}`
				)
					return Response.json({ error: "invalid_client_credentials" }, { status: 401 });
				pushed.push(new URLSearchParams(String(init?.body)));
				return Response.json({ request_uri: requestUri, expires_in: 60 }, { status: 201 });
			default:
				return originalFetch(input, init);
		}
	});
	vi.stubGlobal("fetch", fetch);

	await expect(f.flows.start(origin, `${origin}/unregistered`)).rejects.toMatchObject({ code: "invalid_request" });
	expect(fetch).not.toHaveBeenCalled();
	await expect(f.flows.start(origin, redirect)).rejects.toMatchObject({
		code: "provider_error",
		details: { reason: "oidc_par_unavailable" },
	});
	expect(fetch).toHaveBeenCalledTimes(1);
	discoveredEndpoint = parEndpoint;
	await expect(f.previous.start(origin, redirect)).rejects.toMatchObject({
		code: "provider_error",
		details: { reason: "oidc_client_authentication_failed" },
	});
	expect(await f.store.read((manager) => manager.count(KitOidcLoginFlowsEntity))).toBe(0);

	const started = await f.flows.start(origin, redirect);
	expect(pushed).toHaveLength(1);
	const flow = f.issueCode(started, pushed[0]!.get("nonce"));
	expect([...new URL(flow.authorizationUrl).searchParams]).toEqual([
		["client_id", clientId],
		["request_uri", requestUri],
	]);
	expect(Object.fromEntries(pushed[0]!)).toEqual({
		client_id: clientId,
		response_type: "code",
		response_mode: "fragment",
		scope: "openid",
		prompt: "login",
		redirect_uri: redirect,
		state: flow.state,
		nonce: flow.nonce,
		code_challenge_method: "S256",
		code_challenge: expect.any(String),
	});
	expect(await f.next.complete(origin, flow.flowCookie, flow.input)).toMatchObject({ status: "onboarding" });
	expect(f.grants[0]?.get("redirect_uri")).toBe(redirect);
	expect(f.grants[0]?.has("nonce")).toBe(false);
	expect(createHash("sha256").update(f.grants[0]!.get("code_verifier")!).digest("base64url")).toBe(
		pushed[0]!.get("code_challenge"),
	);
});

for (const driver of ["sqlite", "mysql", "postgres"] as const) {
	it.skipIf(driver !== "sqlite" && !urls[driver])(
		`${driver} 机密登录可跨实例换票、重试绑定，单次领取与签发`,
		async () => {
			const f = await fixture(driver);
			const { member } = await f.services.members.create(
				{ ...f.credentials, display_name: "员工", auth_type: "local", password_mode: "custom" },
				"admin",
			);
			// 登录发起和回调之间密钥轮换，原 PKCE 挑战仍能成功兑换。
			const flow = await f.newCode(f.previous);
			await expect(f.next.complete(origin, randomUUID(), flow.input)).rejects.toMatchObject({ code: "unauthorized" });
			await expect(
				f.next.complete(origin, flow.flowCookie, { ...flow.input, redirect_uri: `${origin}/other` }),
			).rejects.toMatchObject({ code: "unauthorized" });
			const settled = await Promise.allSettled([
				f.next.complete(origin, flow.flowCookie, flow.input),
				f.flows.complete(origin, flow.flowCookie, flow.input),
			]);
			expect(settled.filter((r) => r.status === "fulfilled")).toHaveLength(1);
			expect(settled.find((r) => r.status === "fulfilled")).toMatchObject({ value: { status: "onboarding" } });
			expect(f.grants).toHaveLength(1);
			const verifier = f.grants[0]!.get("code_verifier")!;
			expect(createHash("sha256").update(verifier).digest("base64url")).toBe(
				new URL(flow.authorizationUrl).searchParams.get("code_challenge"),
			);
			const row = await f.store.read((m) =>
				m.findOneByOrFail(KitOidcLoginFlowsEntity, { redirect_uri: redirect, stage: "onboarding" }),
			);
			expect(row.proof_json).not.toContain(f.refreshToken);
			expect(row.proof_json).not.toContain(verifier);
			expect(row.proof_json).not.toContain(flow.nonce);
			expect(row.proof_json).not.toContain(secret);
			await expect(
				f.next.onboard(
					origin,
					flow.flowCookie,
					{ action: "bind", ...f.credentials, password: "wrong-password" },
					flow.state,
				),
			).rejects.toMatchObject({ code: "unauthorized" });
			const bound = await Promise.allSettled([
				f.next.onboard(origin, flow.flowCookie, { action: "bind", ...f.credentials }, flow.state),
				f.flows.onboard(origin, flow.flowCookie, { action: "bind", ...f.credentials }, flow.state),
			]);
			const wins = bound.filter((r) => r.status === "fulfilled");
			expect(wins).toHaveLength(1);
			expect(wins[0]?.value.view.member.member_id).toBe(member.member_id);
			expect(
				(
					await f.services.memberAuth.resolve(wins[0]!.value.sessionToken, {
						transport: "cookie",
						passwordLogin: true,
						oidcIssuer: issuer,
					})
				).view.member.member_id,
			).toBe(member.member_id);
			await expect(
				f.next.onboard(origin, flow.flowCookie, createInput(f.credentials.username), flow.state),
			).rejects.toMatchObject({
				code: "unauthorized",
			});
		},
	);
}

it("拒绝缺失或无效的 ID Token，失败交易无法换票重试或进入首次绑定", async () => {
	const f = await fixture();
	const prior = await f.newCode();
	const earlierIdToken = await f.signIdToken(prior.nonce);
	const cases = [
		{ name: "缺少 ID Token", idToken: () => undefined },
		{ name: "缺少 nonce", idToken: () => f.signIdToken(undefined) },
		{ name: "另一笔登录的 nonce", idToken: () => earlierIdToken },
		{ name: "API audience", idToken: (nonce: string) => f.signIdToken(nonce, { aud: "kit-api" }) },
		{ name: "额外未受信的 audience", idToken: (nonce: string) => f.signIdToken(nonce, { aud: [clientId, "other"] }) },
		{ name: "不同成员", idToken: (nonce: string) => f.signIdToken(nonce, { sub: randomUUID() }) },
		{ name: "不同 Realm", idToken: (nonce: string) => f.signIdToken(nonce, { iss: `${issuer}-other` }) },
		{ name: "已过期", idToken: (nonce: string) => f.signIdToken(nonce, { exp: Math.floor(Date.now() / 1000) - 1 }) },
		{
			name: "无效签名",
			idToken: async (nonce: string) => {
				const [header, payload] = (await f.signIdToken(nonce)).split(".");
				return `${header}.${payload}.invalid`;
			},
		},
	];
	for (const { name, idToken } of cases) {
		const flow = await f.newCode();
		expect(flow.nonce).not.toBe(prior.nonce);
		f.overrideIdToken(flow.input.code, await idToken(flow.nonce));
		await expect(f.next.complete(origin, flow.flowCookie, flow.input), name).rejects.toMatchObject({
			code: "unauthorized",
			details: { reason: "oidc_id_token_invalid" },
		});
		await expect(f.flows.complete(origin, flow.flowCookie, flow.input)).rejects.toMatchObject({
			code: "unauthorized",
		});
		await expect(
			f.flows.onboard(origin, flow.flowCookie, createInput(f.credentials.username), flow.state),
		).rejects.toMatchObject({
			code: "unauthorized",
		});
	}
	expect(f.grants).toHaveLength(cases.length);
	expect(f.userInfo).not.toHaveBeenCalled();
});

it("升级前未换码的登录交易需要重新发起", async () => {
	const f = await fixture();
	const flow = await f.newCode();
	await f.store.write((manager) =>
		manager.update(KitOidcLoginFlowsEntity, { stage: "started" }, { proof_json: JSON.stringify("a".repeat(43)) }),
	);
	await expect(f.next.complete(origin, flow.flowCookie, flow.input)).rejects.toMatchObject({ code: "unauthorized" });
	expect(f.grants).toHaveLength(0);
});

it("已验证原始 ID Token 后可刷新同一 Keycloak 会话的 Access Token", async () => {
	const f = await fixture();
	const { member } = await f.services.members.create(
		{ ...f.credentials, display_name: "员工", auth_type: "local", password_mode: "custom" },
		"admin",
	);
	await f.services.oidcAuthService.bind(member.member_id, f.subject, "admin");
	const flow = await f.newCode();
	expect(await f.next.complete(origin, flow.flowCookie, flow.input)).toMatchObject({
		status: "authenticated",
		session: { view: { member: { member_id: member.member_id } } },
	});
	expect(f.grants.map((grant) => grant.get("grant_type"))).toEqual(["authorization_code", "refresh_token"]);
	expect(f.userInfo).not.toHaveBeenCalled();
});

it("错误密钥可诊断，换票失败后禁止重放，跨来源和过期请求无法换票", async () => {
	const f = await fixture();
	await expect(f.flows.start(origin, `${origin}/unregistered`)).rejects.toMatchObject({ code: "invalid_request" });
	const flow = await f.newCode();
	await expect(f.flows.complete("https://other.example.test", flow.flowCookie, flow.input)).rejects.toMatchObject({
		code: "unauthorized",
	});
	await expect(f.previous.complete(origin, flow.flowCookie, flow.input)).rejects.toMatchObject({
		code: "provider_error",
		details: { reason: "oidc_client_authentication_failed" },
	});
	await expect(f.flows.complete(origin, flow.flowCookie, flow.input)).rejects.toMatchObject({ code: "unauthorized" });
	expect(f.grants).toHaveLength(1);
	const another = await f.newCode();
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(Date.parse(another.expiresAt));
	await expect(f.flows.complete(origin, another.flowCookie, another.input)).rejects.toMatchObject({
		code: "unauthorized",
	});
	expect(f.grants).toHaveLength(1);
});

it("旧无密码成员的内部名不作为成员详情或列表的显示名", async () => {
	const f = await fixture();
	const flow = await f.newCode();
	await f.flows.complete(origin, flow.flowCookie, flow.input);
	const issued = await f.next.onboard(origin, flow.flowCookie, { action: "enter" }, flow.state);
	const { member_id, username } = issued.view.member;
	await f.store.write((m) => m.update(KitMembersEntity, { member_id }, { display_name: username }));
	expect(await f.services.members.get(member_id)).toMatchObject({ display_name: "企业成员" });
	expect(await f.services.members.list({ limit: 10 })).toMatchObject({ data: [{ display_name: "企业成员" }] });
});

it("待绑定到期或取消后无法建号，已解绑企业身份无法重新领取", async () => {
	const f = await fixture();
	vi.useFakeTimers({ toFake: ["Date"] });
	for (const end of ["expire", "cancel", "revoke"] as const) {
		const flow = await f.newCode();
		f.setToken(await f.sign());
		const result = await f.flows.complete(origin, flow.flowCookie, flow.input);
		if (result.status !== "onboarding") throw Error("fixture should require onboarding");
		if (end === "expire") vi.setSystemTime(Date.parse(result.expiresAt));
		else if (end === "cancel") await f.next.cancel(origin, flow.flowCookie, flow.state);
		else {
			const { member } = await f.services.members.create(
				{ ...f.credentials, display_name: "员工", auth_type: "local", password_mode: "custom" },
				"admin",
			);
			await f.services.oidcAuthService.bind(member.member_id, f.subject, "admin");
			await f.services.oidcAuthService.unbind(member.member_id, "admin");
		}
		await expect(f.flows.onboard(origin, flow.flowCookie, { action: "enter" }, flow.state)).rejects.toMatchObject({
			code: end === "revoke" ? "forbidden" : "unauthorized",
		});
	}
});

it("机密客户端遇到历史解绑时拒绝未绑定账号和升级前的待绑定交易", async () => {
	const f = await fixture();
	const pending = await f.newCode();
	expect(await f.flows.complete(origin, pending.flowCookie, pending.input)).toMatchObject({ status: "onboarding" });
	await f.services.auditService.append({
		subject: "legacy-admin",
		action: "members.oidc.unbind",
		target: "member_old",
	});
	const next = await f.newCode();
	await expect(f.next.complete(origin, next.flowCookie, next.input)).rejects.toMatchObject({
		code: "forbidden",
		details: { reason: "member_not_bound" },
	});
	await expect(f.next.onboard(origin, pending.flowCookie, { action: "enter" }, pending.state)).rejects.toMatchObject({
		code: "forbidden",
		details: { reason: "member_not_bound" },
	});
	expect(await f.store.read((m) => m.existsBy(KitMembersEntity, { type: "member" }))).toBe(false);
});

it("会话签发故障同时回滚新成员、绑定和交易消费，相同待绑定交易可重试", async () => {
	const f = await fixture();
	const flow = await f.newCode();
	expect(await f.flows.complete(origin, flow.flowCookie, flow.input)).toMatchObject({ status: "onboarding" });
	const append = f.services.auditService.append.bind(f.services.auditService);
	const failOnce = vi.spyOn(f.services.auditService, "append").mockImplementation(async (entry) => {
		if (entry.action === "member.auth.login") throw Error("injected login audit failure");
		await append(entry);
	});
	await expect(f.flows.onboard(origin, flow.flowCookie, { action: "enter" }, flow.state)).rejects.toThrow("injected");
	expect(await f.store.read((m) => m.existsBy(KitMembersEntity, { type: "member" }))).toBe(false);
	failOnce.mockRestore();
	const issued = await f.next.onboard(origin, flow.flowCookie, { action: "enter" }, flow.state);
	expect(issued.view.member).toMatchObject({ has_password: false, auth_type: "oidc", oidc_bound: true });
});
