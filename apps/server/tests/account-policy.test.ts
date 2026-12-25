import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AdminCookieSessionViewSchema, KitRuntimeConfigSchema } from "@openagentkit/sdk/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.ts";
import { KitAuthBaselineEntity } from "../src/entity/tables/kit-auth-baseline.entity.ts";
import { resolveAdminIdentity } from "../src/http/identity.ts";
import { hasPasswordAdmin, initializeAdmin, maintainAccount } from "../src/service/shared/account-maintenance.ts";
import { dualGroupFingerprint, loadAuthBaseline } from "../src/service/shared/auth-baseline.ts";
import { openDatabaseConnection } from "../src/store/connect.ts";
import { testConfig } from "./helpers/config.ts";
import { createTestApp } from "./helpers/http.ts";
import { createKitServices } from "./helpers/services.ts";

const cleanups: Array<() => Promise<void>> = [];
const username = "test-user";
const adminPassword = "User!2026AdminFixture";
const memberPassword = "User!2026StaffFixture";
const origin = "https://console.test";
const browser = { origin, "x-kit-session": "cookie", "content-type": "application/json" };
afterEach(async () => {
	for (const dispose of cleanups.splice(0).reverse()) await dispose();
});

async function fixture() {
	const dir = await mkdtemp(join(tmpdir(), "kit-new-policy-"));
	const options = { KIT_DATA_DIR: dir, KIT_GATEWAY: "mock", KIT_CORS_ORIGINS: origin, KIT_SSO_ENABLED: "false" };
	const config = testConfig(options);
	const db = await openDatabaseConnection(config);
	const services = createKitServices(config, db);
	cleanups.push(async () => {
		await services.close();
		await rm(dir, { force: true, recursive: true });
	});
	const app = createTestApp(services);
	const post = (path: string, body: object, extra: Record<string, string> = {}) =>
		app.request(path, { method: "POST", headers: { ...browser, ...extra }, body: JSON.stringify(body) });
	const login = (admin: boolean, password: string, extra = {}) =>
		post(admin ? "/api/admin/auth/login" : "/api/kit/auth/login", { username, password, ...extra });
	return { config, db, services, app, login, options, post };
}

it("首管只能初始化一次，路由固定身份，密码只验证目标端，重置撤销旧会话", async () => {
	const { config, db, services, app, login, post } = await fixture();
	const initial = await initializeAdmin(db, config, username, adminPassword);
	expect(await hasPasswordAdmin(db)).toBe(true);
	await expect(initializeAdmin(db, config, "test-second", adminPassword)).rejects.toMatchObject({ code: "conflict" });
	const { member } = await services.members.create(
		{ username, display_name: "员工", password_mode: "custom", password: memberPassword },
		initial.subject,
	);
	expect(member.member_id).not.toBe(initial.member_id);
	expect((await login(true, memberPassword)).status).toBe(401);
	expect((await login(false, adminPassword)).status).toBe(401);
	for (const admin of [true, false])
		expect((await login(admin, admin ? adminPassword : memberPassword, { type: "admin" })).status).toBe(400);
	const first = await login(true, adminPassword);
	expect(first.status).toBe(200);
	const raw = first.headers.get("set-cookie")!;
	expect(raw).toContain("Path=/api/admin; HttpOnly; SameSite=Lax");
	const data = AdminCookieSessionViewSchema.parse(((await first.json()) as { data: unknown }).data);
	expect(data).toMatchObject({
		member_id: initial.member_id,
		login_method: "password",
		subject: initial.subject,
		role: "admin",
	});
	expect(JSON.stringify(data)).not.toContain("kit_admin_session_");
	const cookie = raw.split(";")[0]!;
	const headers = { ...browser, cookie, "x-kit-session-id": data.session_id };
	const me = () => app.request("/api/admin/identity", { headers });
	expect((await me()).status).toBe(200);
	expect((await app.request("/api/kit/auth/me", { headers })).status).toBe(401);
	expect((await post("/api/admin/auth/activity", {}, headers)).status).toBe(200);
	expect((await post("/api/admin/auth/activity", {}, { ...headers, origin: "https://invalid.test" })).status).toBe(403);
	expect(
		(await app.request("/api/admin/identity", { headers: { ...headers, authorization: "Bearer wrong" } })).status,
	).toBe(400);
	await expect(maintainAccount(db, config, initial.member_id, "disable")).rejects.toMatchObject({ code: "conflict" });
	const plan = await post(
		"/api/admin/legacy-ownership/plan",
		{ legacy_subject: "admin:admin:adcb1234", admin_id: initial.member_id },
		headers,
	);
	expect(plan.status).toBe(200);
	expect(((await plan.json()) as { data: { admin_subject: string } }).data.admin_subject).toBe(initial.subject);
	await maintainAccount(db, config, initial.member_id, "reset", "Another!NewSecret07");
	expect((await me()).status).toBe(401);
	expect((await login(true, adminPassword)).status).toBe(401);
	expect((await login(true, "Another!NewSecret07")).status).toBe(200);
	expect((await login(false, memberPassword)).status).toBe(200);
	await maintainAccount(db, config, member.member_id, "disable");
	expect((await login(false, memberPassword)).status).toBe(401);
});

it("密码开关独立且关闭后仅拒绝新签发，不检查企业组或撤销有效 Cookie", async () => {
	const { config, db, services, app, login, options } = await fixture();
	const initial = await initializeAdmin(db, config, username, adminPassword);
	await services.members.create(
		{ username, display_name: "员工", password_mode: "custom", password: memberPassword },
		initial.subject,
	);
	const response = await login(true, adminPassword);
	const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
	const verify = vi.spyOn(services.memberAuth, "verifyCredentials");
	for (const employee of [true, false])
		for (const admin of [true, false]) {
			const next = testConfig({
				...options,
				KIT_MEMBER_PASSWORD_LOGIN_ENABLED: String(employee),
				KIT_ADMIN_PASSWORD_LOGIN_ENABLED: String(admin),
			});
			Object.assign(config, next);
			const data = KitRuntimeConfigSchema.parse(
				((await (await app.request("/api/config")).json()) as { data: unknown }).data,
			);
			expect(data.login!.member.passwordLogin).toBe(employee);
			expect(data.auth!.passwordLogin).toBe(employee);
			expect(data.login!.admin).toEqual({ passwordLogin: admin, oidcLogin: false });
			verify.mockClear();
			expect((await login(false, memberPassword)).status).toBe(employee ? 200 : 403);
			expect((await login(true, adminPassword)).status).toBe(admin ? 200 : 403);
			expect(verify).toHaveBeenCalledTimes(Number(employee) + Number(admin));
			expect((await app.request("/api/admin/identity", { headers: { ...browser, cookie } })).status).toBe(200);
		}
	for (const key of ["KIT_MEMBER_PASSWORD_LOGIN_ENABLED", "KIT_ADMIN_PASSWORD_LOGIN_ENABLED"])
		for (const value of ["", "yes", "0"]) expect(() => loadConfig({ ...options, [key]: value })).toThrow(key);
});

it("双组仅按历史配置指纹恢复，未核实的升级不能打开管理回调", async () => {
	const { db, options } = await fixture();
	const config = testConfig({
		...options,
		KIT_SSO_ENABLED: "true",
		KIT_OIDC_CLIENT_TYPE: "confidential",
		KIT_OIDC_REDIRECT_URIS: "https://staff.test/",
		KIT_OIDC_CLIENT_SECRET: "test-secret",
		KIT_OIDC_ADMIN_GROUP: "/admin",
		KIT_OIDC_USER_GROUP: "/staff",
		KIT_OIDC_ADMIN_REDIRECT_URI: `${origin}/`,
	});
	expect((await loadAuthBaseline(db, config)).oidc?.legacyDualGroup).toBe(false);
	await db.write((m) => m.insert(KitAuthBaselineEntity, { scope: "deployment", policy: "unreviewed" }));
	await expect(loadAuthBaseline(db, config)).rejects.toThrow("缺少升级");
	await db.write((m) =>
		m.update(
			KitAuthBaselineEntity,
			{ scope: "deployment" },
			{ policy: "legacy_dual", policy_hash: dualGroupFingerprint(config.oidc) },
		),
	);
	expect((await loadAuthBaseline(db, config)).oidc?.legacyDualGroup).toBe(true);
	const changed = { ...config.oidc!, clientId: "another-client" };
	await expect(loadAuthBaseline(db, { ...config, oidc: changed })).rejects.toThrow("不符");
	await expect(
		loadAuthBaseline(db, { ...config, oidc: { ...config.oidc!, groups: { adminRedirectUri: `${origin}/` } } }),
	).rejects.toThrow("不符");
});

it("机器密钥轮换保留归属，与浏览器和旧凭据隔离", () => {
	const old = "a".repeat(36),
		next = "b".repeat(36);
	const config = testConfig({ KIT_MACHINE_TOKENS: `sync:${old},sync:${next}` });
	const request = (key: string, extra?: string) => ({
		header: (name: string) => (name === "authorization" ? `Bearer ${key}` : name === extra ? "yes" : undefined),
	});
	const first = resolveAdminIdentity(request(old), config);
	expect(first.subject).toMatch(/^admin:svc:[0-9a-f]{64}$/);
	expect(resolveAdminIdentity(request(next), config)).toEqual(first);
	for (const name of ["origin", "cookie", "sec-fetch-site", "x-kit-session"])
		expect(() => resolveAdminIdentity(request(next, name), config)).toThrow();
	expect(() => resolveAdminIdentity(request(old), testConfig({ KIT_MACHINE_TOKENS: `sync:${next}` }))).toThrow();
	expect(() => testConfig({ ADMIN_TOKEN: old, KIT_MACHINE_TOKENS: `sync:${old}` })).toThrow();
});

it("成功登录不累计失败次数，已有失败也不会被成功清除", async () => {
	const { db, config, login } = await fixture();
	await initializeAdmin(db, config, username, adminPassword);
	for (let i = 0; i < 10; i++) {
		expect((await login(true, adminPassword)).status).toBe(200);
		expect((await login(true, memberPassword)).status).toBe(401);
	}
	expect((await login(true, adminPassword)).status).toBe(429);
}, 15000);
