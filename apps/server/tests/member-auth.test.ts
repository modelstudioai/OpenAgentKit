import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	CookieMemberAuthView,
	KitRuntimeConfig,
	MemberAuthView,
} from "@openagentkit/sdk/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { redactSecrets } from "../src/config.ts";
import { streamSession } from "../src/http/session-stream.ts";
import { openDatabase } from "../src/store/db.ts";
import { KIT_SESSION_IDLE_MS } from "../src/utils/identity-types.ts";
import { signJwt } from "../src/utils/jwt.ts";
import { testConfig } from "./helpers/config.ts";
import { loginHeaders, readLogin, testHeaders } from "./helpers/cookie.ts";
import { createTestApp as createApp } from "./helpers/http.ts";
import { createKitServices } from "./helpers/services.ts";

const dispose: (() => void | Promise<void>)[] = [];
afterEach(async () => {
	for (const close of dispose.splice(0).reverse()) await close();
});

async function makeApp(env: Record<string, string> = {}) {
	const dataDir = mkdtempSync(join(tmpdir(), "kit-member-auth-"));
	dispose.push(() => rmSync(dataDir, { recursive: true, force: true }));
	const config = testConfig({ KIT_GATEWAY: "mock", KIT_DATA_DIR: dataDir, FIXTURE_MACHINE: "admin-token", ...env });
	const db = await openDatabase(dataDir);
	const services = createKitServices(config, db);
	dispose.push(services.close);
	await services.catalog.upsert({ slug: "assistant", display_name: "助手", remote_agent_id: "agent_mock" });
	await services.catalog.setStatus("assistant", "listed");
	return { app: createApp(services), services, config, db, dataDir };
}

type TestApp = Awaited<ReturnType<typeof makeApp>>["app"];
const json = { "content-type": "application/json", "x-kit-protocol-version": "3.0.0" };
const headers = (token: string) => ({ ...json, ...testHeaders(token) });
const password = "Private!Password2026";

async function seedMember(app: TestApp, username = "alice") {
	const response = await app.request("/api/admin/members", {
		method: "POST",
		headers: headers("admin-token"),
		body: JSON.stringify({ username, display_name: username, password_mode: "custom", password }),
	});
	expect(response.status).toBe(201);
}

async function login(app: TestApp, username = "alice") {
	const response = await app.request("/api/kit/auth/login", {
		method: "POST",
		headers: { ...json, ...loginHeaders },
		body: JSON.stringify({ username, password }),
	});
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toBe("no-store");
	return readLogin(response);
}

async function createSession(app: TestApp, token: string) {
	const response = await app.request("/api/kit/sessions", {
		method: "POST",
		headers: headers(token),
		body: JSON.stringify({ agent_slug: "assistant" }),
	});
	expect(response.status).toBe(201);
	return ((await response.json()) as { data: { session_id: string } }).data.session_id;
}

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, marker?: string) {
	let text = "";
	const decoder = new TextDecoder();
	for (;;) {
		const item = await reader.read();
		if (item.done) return text;
		text += decoder.decode(item.value, { stream: true });
		if (marker && text.includes(marker)) return text;
	}
}

describe("员工自助注册", () => {
	const browser = { ...json, origin: "http://localhost:5173", "x-kit-session": "cookie" };
	const input = { username: "Alice", password, confirm_password: password };
	const register = (app: TestApp, changes: Record<string, unknown> = {}, overrides: Record<string, string> = {}) =>
		app.request("/api/kit/auth/register", {
			method: "POST",
			headers: { ...browser, ...overrides },
			body: JSON.stringify({ ...input, ...changes }),
		});

	it.each<Record<string, string>>([
		{},
		{ KIT_MEMBER_REGISTRATION_ENABLED: "false" },
		{ KIT_MEMBER_REGISTRATION_ENABLED: "true", KIT_MEMBER_PASSWORD_LOGIN_ENABLED: "false" },
	])("部署未开放或密码关闭，拒绝直接请求 %#", async (env) => {
		const { app, db } = await makeApp(env);
		const config = (await (await app.request("/api/config")).json()) as {
			data: Required<Pick<KitRuntimeConfig, "login">>;
		};
		expect(config.data.login.member.registration).not.toBe(true);
		expect((await register(app)).status).toBe(403);
		expect(db.prepare("SELECT COUNT(*) AS n FROM kit_members").get()?.n).toBe(0);
	});

	it("自助注册只创建普通员工，并发重名不能覆盖，不签发会话或记录凭据", async () => {
		const { app, db, services } = await makeApp({ KIT_MEMBER_REGISTRATION_ENABLED: "true" });
		const config = (await (await app.request("/api/config")).json()) as {
			data: Required<Pick<KitRuntimeConfig, "login">>;
		};
		expect(config.data.login.member.registration).toBe(true);
		expect(config.data.login.admin).not.toHaveProperty("registration");
		expect((await register(app, {}, { origin: "https://other.example.test" })).status).toBe(403);
		expect((await register(app, {}, { authorization: "Bearer not-accepted" })).status).toBe(400);
		for (const change of [
			{ type: "admin" },
			{ username: "?" },
			{ confirm_password: "different" },
			{ password: "secret", confirm_password: "secret" },
			{ username: "private" },
			{ oidc_binding: { sub: "other" } },
		]) {
			const refused = await register(app, change);
			expect(refused.status).toBe(400);
			expect(await refused.text()).not.toContain(password);
		}
		const results = await Promise.all([register(app), register(app, { username: " alice " })]);
		expect(results.map((r) => r.status).sort()).toEqual([204, 409]);
		const created = results.find((r) => r.status === 204)!;
		expect(created.headers.get("set-cookie")).toBeNull();
		expect(created.headers.get("cache-control")).toBe("no-store");
		expect(await created.text()).toBe("");
		expect(db.prepare("SELECT username,type,display_name FROM kit_members").all()).toEqual([
			{ username: "alice", type: "member", display_name: "alice" },
		]);
		expect(db.prepare("SELECT COUNT(*) AS n FROM kit_member_sessions").get()?.n).toBe(0);
		const { member } = await login(app);
		expect(member).toMatchObject({ username: "alice", has_password: true, oidc_bound: false });
		const audit = await services.audit.list();
		expect(audit.filter((row) => row.action === "members.register")).toMatchObject([{ target: member.member_id }]);
		expect(JSON.stringify(audit)).not.toContain(password);
	});

	it("注册失败整体回滚，限流响应附等待时间", async () => {
		const { app, services, db } = await makeApp({ KIT_MEMBER_REGISTRATION_ENABLED: "true" });
		vi.spyOn(services.audit, "append").mockRejectedValueOnce(new Error("audit unavailable"));
		expect((await register(app)).status).toBe(500);
		expect(db.prepare("SELECT COUNT(*) AS n FROM kit_members").get()?.n).toBe(0);
		expect((await register(app)).status).toBe(204);
		for (let i = 0; i < 8; i++) expect((await register(app)).status).toBe(409);
		const limited = await register(app, { username: "other" });
		expect(limited.status).toBe(429);
		expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
	});
});

describe("本地成员认证", () => {
	it("JSON 后缀媒体类型可以登录，格式损坏时响应和日志都不会包含请求内容", async () => {
		const { app } = await makeApp();
		await seedMember(app);
		const vendorHeaders = { ...loginHeaders, "content-type": "application/vnd.kit+json; charset=utf-8" };
		const loginResponse = await app.request("/api/kit/auth/login", {
			method: "POST",
			headers: vendorHeaders,
			body: JSON.stringify({ username: "alice", password }),
		});
		expect(loginResponse.status).toBe(200);
		const sensitive = "private-marker";
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const response = await app.request("/api/kit/auth/login", {
				method: "POST",
				headers: { ...json, ...loginHeaders },
				body: sensitive,
			});
			expect(response.status).toBe(400);
			const body = await response.text();
			expect(JSON.parse(body)).toMatchObject({ error: { code: "invalid_request", message: "JSON 请求体格式无效" } });
			expect(body).not.toContain(sensitive);
			expect(JSON.stringify(logged.mock.calls)).not.toContain(sensitive);
		} finally {
			logged.mockRestore();
		}
	});

	it("SSE 首段尚未读取就断开时释放认证绑定且不会订阅上游", async () => {
		const close = vi.fn();
		const started = vi.fn();
		const connection = new AbortController();
		const grant = { signal: new AbortController().signal, assertActive: () => {}, close };
		const response = streamSession(connection.signal, grant, async function* () {
			started();
			yield { type: "ping", data: { t: 1 } };
		});
		const cancelled = response.body!.cancel();
		connection.abort();
		await cancelled;
		await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
		expect(started).not.toHaveBeenCalled();
	});

	it("默认要求登录；管理员创建后可登录、刷新恢复并保持跨设备会话归属；退出仅撤销当前凭据", async () => {
		const { app, services, db, config, dataDir } = await makeApp({ KIT_SESSION_COOKIE_NAME: "member_restore" });
		expect(config.authMode).toBe("oidc");
		expect(config.oidc).toBeDefined();
		expect((await app.request("/api/kit/agents")).status).toBe(401);
		const publicConfig = (await (await app.request("/api/config")).json()) as { data: { auth: unknown } };
		expect(publicConfig.data.auth).toMatchObject({
			mode: "oidc",
			passwordLogin: true,
			oidc: { issuer: config.oidc?.issuer },
		});
		await seedMember(app);
		const first = await login(app, " ALICE ");
		const second = await login(app);
		expect(first.credential).toMatch(/^kit_member_[A-Za-z0-9_-]{43}$/);
		expect(second.credential).not.toBe(first.credential);
		expect(
			(await app.request("/api/kit/auth/me", { headers: { authorization: `Bearer ${first.credential}` } })).status,
		).toBe(401);
		expect(second.member.member_id).toBe(first.member.member_id);
		expect(Date.parse(first.expires_at) - Date.now()).toBeGreaterThan(KIT_SESSION_IDLE_MS - 5000);
		const sessionId = await createSession(app, first.credential);
		const list = (await (await app.request("/api/kit/sessions", { headers: headers(second.credential) })).json()) as {
			data: { session_id: string }[];
		};
		expect(list.data.map((entry) => entry.session_id)).toEqual([sessionId]);
		expect((await services.sessionIndex.get(sessionId))?.subject_id).toBe(first.member.member_id);
		const restoredDb = await openDatabase(dataDir);
		dispose.push(() => restoredDb.close());
		const restarted = createApp(createKitServices(config, restoredDb));
		const me = await restarted.request("/api/kit/auth/me", { headers: headers(first.credential) });
		expect(me.status).toBe(200);
		expect(me.headers.get("cache-control")).toBe("no-store");
		const restored = ((await me.json()) as { data: MemberAuthView }).data;
		expect(restored.identity.subjectId).toBe(first.member.member_id);
		expect(restored.member).toEqual(first.member);
		expect(Date.parse(restored.expires_at!)).toBeGreaterThanOrEqual(Date.parse(first.expires_at));
		const stored = JSON.stringify(db.prepare("SELECT * FROM kit_member_sessions").all());
		expect(stored).not.toContain(first.credential);
		expect(stored).not.toContain(password);
		expect(stored).toContain(createHash("sha256").update(first.credential).digest("hex"));
		const audit = JSON.stringify(await services.audit.list());
		expect(audit).not.toContain(first.credential);
		expect(audit).not.toContain(password);
		for (let attempt = 0; attempt < 2; attempt++) {
			expect(
				(await app.request("/api/kit/auth/logout", { method: "POST", headers: headers(first.credential) })).status,
			).toBe(204);
		}
		expect((await app.request("/api/kit/auth/me", { headers: headers(first.credential) })).status).toBe(401);
		expect((await app.request("/api/kit/auth/me", { headers: headers(second.credential) })).status).toBe(200);
	});

	it("未知账号与错密码响应一致；参数错误不回显输入，匿名 cookie 不能绕过登录限流", async () => {
		const { app } = await makeApp();
		await seedMember(app);
		const wrong = async (username: string, value = "Wrong!Password2026", cookie = "") =>
			app.request("/api/kit/auth/login", {
				method: "POST",
				headers: { ...json, ...loginHeaders, cookie },
				body: JSON.stringify({ username, password: value }),
			});
		const unknown = await wrong("missing");
		const known = await wrong("alice");
		expect(unknown.status).toBe(401);
		expect(known.status).toBe(401);
		const [unknownBody, knownBody] = [await unknown.json(), await known.json()];
		expect(unknownBody).toEqual(knownBody);
		// 专用 message_key 让 Web 端按界面语言翻译，不和会话过期共用提示。
		expect(unknownBody).toMatchObject({
			error: { code: "unauthorized", message_key: "serverErrors.invalidCredentials" },
		});
		const invalid = await wrong("alice", "sensitive-".repeat(100));
		expect(invalid.status).toBe(400);
		expect(await invalid.text()).not.toContain("sensitive-");
		for (let attempt = 1; attempt < 10; attempt++) {
			expect((await wrong("alice", "Wrong!Password2026", `kit_subject=rotated-${attempt}`)).status).toBe(401);
		}
		const limited = await wrong("ALICE", "Wrong!Password2026", "kit_subject=last");
		expect(limited.status).toBe(429);
		expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
		expect(await limited.text()).not.toContain("Wrong!Password2026");
	}, 15_000);

	it("成员会话和附件按身份隔离，并拒绝旧匿名 Cookie 与外部 JWT", async () => {
		const legacySecret = "legacy-test-signing-secret";
		const { app, db } = await makeApp({ KIT_JWT_SECRET: legacySecret });
		await seedMember(app);
		await seedMember(app, "bob");
		const alice = await login(app);
		const bob = await login(app, "bob");
		const sessionId = await createSession(app, alice.credential);
		expect((await app.request(`/api/kit/sessions/${sessionId}`, { headers: headers(bob.credential) })).status).toBe(
			404,
		);
		expect(
			(await app.request(`/api/kit/sessions/${sessionId}/events`, { headers: headers(bob.credential) })).status,
		).toBe(404);
		expect(
			(await app.request(`/api/kit/sessions/${sessionId}/stream`, { headers: headers(bob.credential) })).status,
		).toBe(404);
		const form = new FormData();
		form.append("file", new Blob(["private"]), "private.txt");
		const uploaded = await app.request("/api/kit/files", {
			method: "POST",
			headers: testHeaders(alice.credential),
			body: form,
		});
		expect(uploaded.status).toBe(201);
		const fileId = ((await uploaded.json()) as { data: { file_id: string } }).data.file_id;
		expect((await app.request(`/api/kit/files/${fileId}/download`, { headers: headers(bob.credential) })).status).toBe(
			404,
		);
		const mount = await app.request("/api/kit/sessions", {
			method: "POST",
			headers: headers(bob.credential),
			body: JSON.stringify({ agent_slug: "assistant", files: [{ file_id: fileId }] }),
		});
		expect(mount.status).toBe(404);
		expect(
			(
				await app.request(`/api/kit/sessions/${sessionId}`, {
					headers: { cookie: `kit_subject=${alice.member.member_id}` },
				})
			).status,
		).toBe(401);
		expect((await app.request("/api/kit/sessions", { headers: headers("invalid-token") })).status).toBe(401);
		const jwt = signJwt({ sub: "trusted-external-user", name: "External" }, legacySecret);
		const jwtMe = await app.request("/api/kit/auth/me", { headers: headers(jwt) });
		expect(jwtMe.status).toBe(401);
		const impersonation = signJwt({ sub: alice.member.member_id }, legacySecret);
		expect((await app.request("/api/kit/auth/me", { headers: headers(impersonation) })).status).toBe(401);
		expect(db.prepare("SELECT COUNT(*) AS count FROM kit_sessions").get()?.count).toBe(1);
	});

	it("旧式隐式 Bearer 登录被拒绝，CORS 允许企业令牌兑换所需的授权头", async () => {
		const { app } = await makeApp({ KIT_CORS_ORIGINS: "https://experience.example.com" });
		await seedMember(app);
		const preflight = await app.request("/api/kit/auth/login", {
			method: "OPTIONS",
			headers: {
				origin: "https://experience.example.com",
				"access-control-request-method": "POST",
				"access-control-request-headers": "content-type,authorization",
			},
		});
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-headers")).toContain("authorization");
		expect(preflight.headers.get("access-control-allow-headers")).toContain("x-kit-session-id");
		const response = await app.request("/api/kit/auth/login", {
			method: "POST",
			headers: { ...json, origin: "https://experience.example.com", authorization: "Bearer expired-login" },
			body: JSON.stringify({ username: "alice", password }),
		});
		expect([400, 403]).toContain(response.status);
		expect(response.headers.get("access-control-allow-origin")).toBe("https://experience.example.com");
		expect(response.headers.get("set-cookie")).toBeNull();
		expect(await response.text()).not.toContain("access_token");
	});

	it("浏览器登录签发隔离的 Cookie，跨源写入和旧标签页无法操作当前会话", async () => {
		const origin = "https://web.example.test";
		const { app, db } = await makeApp({
			KIT_PUBLIC_BASE_URL: "https://kit.example.test/tenant",
			KIT_CORS_ORIGINS: origin,
			KIT_SESSION_COOKIE_SAME_SITE: "none",
		});
		await seedMember(app);
		const browser = { ...json, "x-kit-session": "cookie" };
		const signIn = (source?: string) =>
			app.request("/api/kit/auth/login", {
				method: "POST",
				headers: { ...browser, ...(source ? { origin: source } : {}) },
				body: JSON.stringify({ username: "alice", password }),
			});
		for (const source of [undefined, "null", "https://other.example.test"]) {
			const denied = await signIn(source);
			expect(denied.status).toBe(403);
			expect(denied.headers.get("set-cookie")).toBeNull();
		}
		const first = await signIn(origin);
		const cookieHeader = first.headers.get("set-cookie")!;
		expect(cookieHeader).toMatch(/^kit_session_[0-9a-f]{16}=kit_member_/);
		expect(redactSecrets(cookieHeader)).toContain("=kit_member_***;");
		for (const attribute of ["HttpOnly", "SameSite=None", "Secure", "Path=/tenant/api/kit", "Expires="])
			expect(cookieHeader).toContain(attribute);
		expect(cookieHeader).not.toContain("Domain=");
		const firstView = ((await first.json()) as { data: CookieMemberAuthView }).data;
		expect(firstView).not.toHaveProperty("access_token");
		expect(firstView.session_id).toBeTruthy();
		const next = await signIn(origin);
		const view = ((await next.json()) as { data: CookieMemberAuthView }).data;
		expect(view.session_id).not.toBe(firstView.session_id);
		const cookie = next.headers.get("set-cookie")!.split(";")[0]!;
		const current = { ...browser, cookie, origin, "x-kit-session-id": view.session_id };
		const stale = { ...current, "x-kit-session-id": firstView.session_id };
		expect((await app.request("/api/kit/auth/me", { headers: { ...browser, cookie } })).status).toBe(200);
		expect((await app.request("/api/kit/agents", { headers: { ...browser, cookie } })).status).toBe(401);
		expect((await app.request("/api/kit/agents", { headers: { cookie } })).status).toBe(401);
		expect((await app.request("/api/kit/agents", { headers: stale })).status).toBe(401);
		const logout = (headers: Record<string, string>) =>
			app.request("/api/kit/auth/logout", { method: "POST", headers });
		expect((await logout({ ...current, origin: "https://other.example.test" })).status).toBe(403);
		const staleLogout = await logout(stale);
		expect(staleLogout.status).toBe(401);
		expect(staleLogout.headers.get("set-cookie")).toBeNull();
		expect((await app.request("/api/kit/auth/activity", { method: "POST", headers: stale })).status).toBe(401);
		expect((await app.request("/api/kit/auth/activity", { method: "POST", headers: current })).status).toBe(200);
		expect((await app.request("/api/kit/agents", { headers: current })).status).toBe(200);
		const signedOut = await logout(current);
		expect(signedOut.status).toBe(204);
		expect(signedOut.headers.get("set-cookie")).toContain("Expires=Thu, 01 Jan 1970");
		expect((await app.request("/api/kit/auth/me", { headers: current })).status).toBe(401);
		const retry = await logout(current);
		expect(retry.status).toBe(204);
		expect(retry.headers.get("set-cookie")).toBe(signedOut.headers.get("set-cookie"));
		expect((await logout(stale)).status).toBe(401);
		db.prepare("UPDATE kit_member_sessions SET expires_at = ?").run(new Date(0).toISOString());
		const expired = await logout({
			...current,
			cookie: cookieHeader.split(";")[0]!,
			"x-kit-session-id": firstView.session_id,
		});
		expect(expired.status).toBe(204);
		expect(expired.headers.get("set-cookie")).toBe(signedOut.headers.get("set-cookie"));
	});

	it("回环 HTTP 使用同站 Cookie，同一主机的另一实例使用自己的会话名", async () => {
		const { app, services } = await makeApp();
		await seedMember(app);
		const browser = { ...json, origin: "http://localhost:5173", "x-kit-session": "cookie" };
		const login = await app.request("/api/kit/auth/login", {
			method: "POST",
			headers: browser,
			body: JSON.stringify({ username: "alice", password }),
		});
		expect(login.status).toBe(200);
		const header = login.headers.get("set-cookie")!;
		expect(header).toContain("Path=/api/kit; HttpOnly; SameSite=Lax;");
		expect(header).not.toContain("Secure");
		const headers = { ...browser, cookie: header.split(";")[0]! };
		expect((await app.request("/api/kit/auth/me", { headers })).status).toBe(200);
		const otherPort = createApp(services);
		expect((await otherPort.request("/api/kit/auth/me", { headers })).status).toBe(401);
		const publicServer = createApp({
			...services,
			config: { ...services.config, publicBaseUrl: "https://kit.example.test" },
		});
		const preflight = await publicServer.request("/api/kit/auth/login", {
			method: "OPTIONS",
			headers: {
				origin: browser.origin,
				"access-control-request-headers": "X-Kit-Session",
				"access-control-request-method": "POST",
			},
		});
		expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
		const fromLocal = await publicServer.request("/api/kit/auth/login", {
			method: "POST",
			headers: browser,
			body: JSON.stringify({ username: "alice", password }),
		});
		expect(fromLocal.status).toBe(403);
		const sameOrigin = await publicServer.request("/api/kit/auth/login", {
			method: "POST",
			headers: { ...browser, origin: "https://kit.example.test" },
			body: JSON.stringify({ username: "alice", password }),
		});
		expect(sameOrigin.status).toBe(200);
		expect(sameOrigin.headers.get("set-cookie")).toContain("Secure");
	});

	it("仅显式活动续期，读取智能体与后台轮询保留原到期时间", async () => {
		const { app } = await makeApp();
		await seedMember(app);
		const first = await login(app);
		const auth = headers(first.credential);
		const baseline = Date.parse(first.expires_at);
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			vi.setSystemTime(Date.now() + 60 * 60 * 1000);
			const expiry = async () => {
				const restored = await app.request("/api/kit/auth/me", { headers: auth });
				expect(restored.status).toBe(200);
				return Date.parse(((await restored.json()) as { data: MemberAuthView }).data.expires_at!);
			};
			expect((await app.request("/api/kit/sessions", { headers: auth })).status).toBe(200);
			expect(await expiry()).toBe(baseline);
			expect((await app.request("/api/kit/agents", { headers: auth })).status).toBe(200);
			expect(await expiry()).toBe(baseline);
			expect((await app.request("/api/kit/auth/activity", { method: "POST", headers: auth })).status).toBe(200);
			expect(await expiry()).toBeGreaterThan(baseline);
		} finally {
			vi.useRealTimers();
		}
	});

	it("退出会关闭已打开的 SSE 并拒绝继续请求，另一个有效设备的流可继续", async () => {
		const { app, services } = await makeApp();
		await seedMember(app);
		const first = await login(app);
		const other = await login(app);
		const sessionId = await createSession(app, first.credential);
		const interrupted = vi.spyOn(services.gateway, "interrupt");
		const response = await app.request(`/api/kit/sessions/${sessionId}/stream`, {
			headers: headers(first.credential),
		});
		const reader = response.body?.getReader();
		if (!reader) throw new Error("SSE reader missing");
		await readUntil(reader, "event: ready");
		const otherResponse = await app.request(`/api/kit/sessions/${sessionId}/stream`, {
			headers: headers(other.credential),
		});
		const otherReader = otherResponse.body?.getReader();
		if (!otherReader) throw new Error("SSE reader missing");
		await readUntil(otherReader, "event: ready");
		try {
			const ended = readUntil(reader);
			expect(
				(await app.request("/api/kit/auth/logout", { method: "POST", headers: headers(first.credential) })).status,
			).toBe(204);
			expect(await ended).toContain('"code":"unauthorized"');
			expect(interrupted).not.toHaveBeenCalled();
			const continued = readUntil(otherReader, "event: event");
			const sent = await app.request(`/api/kit/sessions/${sessionId}/messages`, {
				method: "POST",
				headers: headers(other.credential),
				body: JSON.stringify({ text: "still connected" }),
			});
			expect(sent.status).toBe(202);
			expect(await continued).toContain("event: event");
			expect(
				(await app.request(`/api/kit/sessions/${sessionId}/stream`, { headers: headers(first.credential) })).status,
			).toBe(401);
		} finally {
			await reader.cancel();
			await otherReader.cancel();
		}
	});

	it("鉴权等待期间授权被取消时丢弃待发送帧", async () => {
		const { app, services } = await makeApp();
		await seedMember(app);
		const signedIn = await login(app);
		const sessionId = await createSession(app, signedIn.credential);
		const grant = new AbortController();
		let finishCheck!: () => void;
		const pendingCheck = new Promise<void>((resolve) => {
			finishCheck = resolve;
		});
		const assertActive = vi.fn(() => pendingCheck);
		vi.spyOn(services.memberAuth, "bindStream").mockResolvedValue({
			signal: grant.signal,
			assertActive,
			close: vi.fn(),
		});
		const response = await app.request(`/api/kit/sessions/${sessionId}/stream`, {
			headers: headers(signedIn.credential),
		});
		expect(response.status).toBe(200);
		const reader = response.body?.getReader();
		if (!reader) throw new Error("SSE reader missing");
		try {
			const ended = readUntil(reader);
			await vi.waitFor(() => expect(assertActive).toHaveBeenCalledOnce());
			grant.abort();
			finishCheck();
			const text = await ended;
			expect(text.match(/^event: .+$/gm)).toEqual(["event: error"]);
			expect(text).toContain('"code":"unauthorized"');
		} finally {
			finishCheck();
			await reader.cancel();
		}
	});

	it("已开 SSE 在登录到期后主动关闭，过期凭据无法恢复登录", async () => {
		const { app, db } = await makeApp();
		await seedMember(app);
		const signedIn = await login(app);
		const sessionId = await createSession(app, signedIn.credential);
		const expiresAt = new Date(Date.now() + 800).toISOString();
		db.prepare("UPDATE kit_member_sessions SET expires_at = ?").run(expiresAt);
		const response = await app.request(`/api/kit/sessions/${sessionId}/stream`, {
			headers: headers(signedIn.credential),
		});
		expect(response.status).toBe(200);
		const reader = response.body?.getReader();
		if (!reader) throw new Error("SSE reader missing");
		await readUntil(reader, "event: ready");
		expect(await readUntil(reader)).toContain('"code":"unauthorized"');
		expect((await app.request("/api/kit/auth/me", { headers: headers(signedIn.credential) })).status).toBe(401);
		await reader.cancel();
	});

	it.each(["data", "unauthorized"])("读端暂停消费 %s 帧时退出仍释放 SSE、认证绑定与上游订阅", async (blockedFrame) => {
		const { app, services } = await makeApp();
		await seedMember(app);
		const signedIn = await login(app);
		const sessionId = await createSession(app, signedIn.credential);
		const bind = services.memberAuth.bindStream.bind(services.memberAuth);
		const released = vi.fn();
		vi.spyOn(services.memberAuth, "bindStream").mockImplementation(async (record) => {
			const binding = await bind(record);
			return {
				...binding,
				close() {
					binding.close();
					released();
				},
			};
		});
		let upstreamClosed = false;
		const source = services.gateway.streamEvents;
		vi.spyOn(services.gateway, "streamEvents").mockImplementation(async function* (...args) {
			try {
				yield* source(...args);
			} finally {
				upstreamClosed = true;
			}
		});
		const response = await app.request(`/api/kit/sessions/${sessionId}/stream`, {
			headers: headers(signedIn.credential),
		});
		expect(response.status).toBe(200);
		// 不读取 body：ready 填满输出队列，下一条数据或认证错误会阻塞 writer。
		await vi.waitFor(() => expect(services.metrics.snapshot().kit_sse_streams_active).toBe(1));
		try {
			if (blockedFrame === "data") {
				const sent = await app.request(`/api/kit/sessions/${sessionId}/messages`, {
					method: "POST",
					headers: headers(signedIn.credential),
					body: JSON.stringify({ text: "approval" }),
				});
				expect(sent.status).toBe(202);
			}
			expect(upstreamClosed).toBe(false);
			expect(released).not.toHaveBeenCalled();
			expect(
				(await app.request("/api/kit/auth/logout", { method: "POST", headers: headers(signedIn.credential) })).status,
			).toBe(204);
			await vi.waitFor(() => {
				expect(services.metrics.snapshot().kit_sse_streams_active).toBe(0);
				expect(upstreamClosed).toBe(true);
				expect(released).toHaveBeenCalledOnce();
			});
		} finally {
			await response.body?.cancel();
		}
	});
});
