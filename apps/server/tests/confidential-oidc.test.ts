import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { afterEach, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.ts";
import { KitMembersEntity } from "../src/entity/tables/kit-members.entity.ts";
import { KitOidcLoginFlowsEntity } from "../src/entity/tables/kit-oidc-login-flows.entity.ts";
import { ConfidentialOidcService } from "../src/service/shared/confidential-oidc.ts";
import { openDatabaseConnection } from "../src/store/connect.ts";
import { createKitServices } from "./helpers/services.ts";

const origin = "https://employee.example.test";
const redirect = `${origin}/web/`;
const issuer = "https://sso.example.test/realms/test";
const clientId = "kit-web";
const secret = "fixture: % + ~";
const wrongSecret = "previous secret";
const urls = { mysql: process.env.KIT_TEST_MYSQL_URL, postgres: process.env.KIT_TEST_POSTGRES_URL };
const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

async function fixture(driver: "mysql" | "postgres" | "sqlite" = "sqlite", parEnabled = false) {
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
	});
	const store = await openDatabaseConnection(config);
	const services = createKitServices(config, store);
	cleanup.push(services.close);
	const other = driver === "sqlite" ? store : await openDatabaseConnection(config);
	const second = createKitServices(config, other);
	if (store !== other) cleanup.push(second.close);
	const flows = new ConfidentialOidcService(config, store, services.oidcAuthService);
	const next = new ConfidentialOidcService(config, other, second.oidcAuthService);
	if (config.oidc?.clientType !== "confidential") throw Error("fixture missing confidential client");
	const previous = new ConfidentialOidcService(
		{ ...config, oidc: { ...config.oidc, clientSecret: wrongSecret } },
		store,
		services.oidcAuthService,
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
	const upstream = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		if (String(input).endsWith("/certs")) return Response.json({ keys: [jwk] });
		if (String(input) === `${issuer}/protocol/openid-connect/userinfo`) return userInfo(init);
		expect(String(input)).toBe(`${issuer}/protocol/openid-connect/token`);
		expect(init?.redirect).toBe("error");
		const body = init?.body as URLSearchParams;
		grants.push(body);
		const basic = new Headers(init?.headers).get("authorization");
		// 预期 OAuth form 编码后再 Basic，覆盖保留字符及密钥中的空格。
		if (basic !== `Basic ${Buffer.from("kit-web:fixture%3A+%25+%2B+%7E").toString("base64")}`)
			return Response.json(
				{ error: "invalid_client", error_description: `upstream detail ${secret}` },
				{ status: 401 },
			);
		if (body.get("grant_type") === "refresh_token") {
			if (body.get("refresh_token") !== refreshToken) return Response.json({ error: "invalid_grant" }, { status: 400 });
			return Response.json({ access_token: await sign() });
		}
		const code = body.get("code")!;
		const nonce = noncesByCode.get(code);
		if (!nonce) throw Error("fixture should record the nonce from the authorization request");
		const idToken = idTokenOverrides.has(code) ? idTokenOverrides.get(code) : await signIdToken(nonce);
		return Response.json({ access_token: token, id_token: idToken, refresh_token: refreshToken });
	});
	vi.stubGlobal("fetch", upstream);
	const issueCode = (flow: Awaited<ReturnType<ConfidentialOidcService["start"]>>, nonce: string | null) => {
		if (!nonce) throw Error("fixture should see a nonce in the authorization request");
		const input = { state: flow.state, redirect_uri: redirect, code: randomUUID() };
		noncesByCode.set(input.code, nonce);
		return { ...flow, input, nonce };
	};
	const newCode = async (service = flows) => {
		const flow = await service.start(origin, redirect);
		return issueCode(flow, new URL(flow.authorizationUrl).searchParams.get("nonce"));
	};
	return {
		config,
		services,
		flows,
		next,
		previous,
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
	const result = await f.next.onboard(origin, flow.flowCookie, { action: "skip" }, flow.state);
	expect(result.view.member).toMatchObject({
		auth_type: "oidc",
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
	const result = await f.next.onboard(origin, flow.flowCookie, { action: "skip" }, flow.state);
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
		const result = await f.next.onboard(origin, flow.flowCookie, { action: "skip" }, flow.state);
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
			await expect(f.next.onboard(origin, flow.flowCookie, { action: "skip" }, flow.state)).rejects.toMatchObject({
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
		await expect(f.flows.onboard(origin, flow.flowCookie, { action: "skip" }, flow.state)).rejects.toMatchObject({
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
		await expect(f.flows.onboard(origin, flow.flowCookie, { action: "skip" }, flow.state)).rejects.toMatchObject({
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
	await expect(f.next.onboard(origin, pending.flowCookie, { action: "skip" }, pending.state)).rejects.toMatchObject({
		code: "forbidden",
		details: { reason: "member_not_bound" },
	});
	expect(await f.store.read((m) => m.existsBy(KitMembersEntity, { username: f.credentials.username }))).toBe(false);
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
	await expect(f.flows.onboard(origin, flow.flowCookie, { action: "skip" }, flow.state)).rejects.toThrow("injected");
	expect(await f.store.read((m) => m.existsBy(KitMembersEntity, { username: f.credentials.username }))).toBe(false);
	failOnce.mockRestore();
	const issued = await f.next.onboard(origin, flow.flowCookie, { action: "skip" }, flow.state);
	expect(issued.view.member).toMatchObject({ username: f.credentials.username, auth_type: "oidc" });
});
