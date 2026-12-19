import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.ts";
import { KitMemberSessionsEntity } from "../src/entity/tables/kit-member-sessions.entity.ts";
import { AuditService } from "../src/service/shared/audit.ts";
import { AuthSourceRegistry } from "../src/service/shared/auth-sources.ts";
import { MemberAuthService } from "../src/service/shared/member-auth.ts";
import { MemberDirectoryService } from "../src/service/shared/member-directory.ts";
import { OidcAuthService } from "../src/service/shared/oidc-auth.ts";
import { openDatabaseConnection } from "../src/store/connect.ts";
import { migrateSqliteSchema } from "../src/store/db.ts";
import { createSqliteDatabase } from "../src/store/sqlite.ts";
import { createKitServices } from "./helpers/services.ts";

const hour = 3_600_000;
const issuer = "https://sso.example.test/realms/kit";
const cookie = { transport: "cookie", passwordLogin: true, oidcIssuer: issuer } as const;
const bearer = { ...cookie, transport: "bearer" } as const;
const cleanup: (() => Promise<void> | void)[] = [];

afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

type Backend = "mysql" | "postgres" | "sqlite";
const urls = { mysql: process.env.KIT_TEST_MYSQL_URL, postgres: process.env.KIT_TEST_POSTGRES_URL };

async function fixture(driver: Backend = "sqlite") {
	const credentials = { username: `session-${randomUUID().slice(0, 12)}`, password: "Session!2026Fixture" };
	const config = loadConfig({
		KIT_GATEWAY: "mock",
		KIT_AUTH_MODE: "oidc",
		KIT_OIDC_ISSUER: issuer,
		KIT_OIDC_CLIENT_ID: "kit-web",
		KIT_OIDC_AUDIENCE: "kit-api",
		KIT_OIDC_PASSWORD_LOGIN: "true",
		...(driver !== "sqlite" ? { KIT_DB_DRIVER: driver, KIT_DATABASE_URL: urls[driver] } : {}),
	});
	const db = driver === "sqlite" ? new DatabaseSync(":memory:") : undefined;
	if (db) await migrateSqliteSchema(db);
	const store = db ? createSqliteDatabase(db) : await openDatabaseConnection(config);
	const services = createKitServices(config, store);
	cleanup.push(services.close);
	const { member } = await services.members.create(
		{ ...credentials, display_name: "成员", password_mode: "custom" },
		"admin",
	);
	const otherStore = db ? store : await openDatabaseConnection(config);
	if (otherStore !== store) cleanup.push(otherStore.close);
	const directory = new MemberDirectoryService(otherStore);
	const audit = new AuditService(otherStore);
	const sources = new AuthSourceRegistry(config, directory);
	const other = new MemberAuthService(directory, otherStore, audit, config, sources);
	const otherOidc = new OidcAuthService(config, otherStore, directory, audit, other, sources);
	return {
		store,
		audit: services.auditService,
		member,
		credentials,
		local: services.memberAuth,
		oidc: services.oidcAuthService,
		other,
		otherOidc,
	};
}

async function sessionLifetime(driver: Backend) {
	const { store, local, member, credentials } = await fixture(driver);
	vi.useFakeTimers({ toFake: ["Date"] });
	const start = Date.now();
	const afterHours = (h: number) => vi.setSystemTime(start + h * hour);
	const legacy = `kit_member_${randomBytes(32).toString("base64url")}`;
	const expiry = (h: number) => new Date(start + h * hour).toISOString();
	await store.write((manager) =>
		manager.insert(KitMemberSessionsEntity, {
			token_hash: createHash("sha256").update(legacy).digest("hex"),
			member_id: member.member_id,
			created_at: expiry(0),
			expires_at: expiry(8),
		}),
	);
	const issued = await local.login(credentials, "cookie");
	expect(issued.absoluteExpiresAt).toBe(expiry(168));
	expect(issued.view).toMatchObject({ expires_at: expiry(12), member: { member_id: member.member_id } });
	expect(issued.view.session_id).toBeTruthy();
	await expect(local.resolve(issued.view.session_id!, cookie)).rejects.toMatchObject({ code: "unauthorized" });
	await expect(local.resolve(issued.sessionToken, bearer)).rejects.toMatchObject({ code: "unauthorized" });
	afterHours(7);
	await expect(local.resolve(legacy, { ...bearer, activity: true })).rejects.toMatchObject({ code: "unauthorized" });
	afterHours(8);
	await expect(local.resolve(legacy, bearer)).rejects.toMatchObject({ code: "unauthorized" });
	expect((await local.resolve(issued.sessionToken, cookie)).view.expires_at).toBe(expiry(12));
	const idle = await local.login(credentials);
	for (let elapsed = 10; elapsed < 168; elapsed += 10) {
		afterHours(elapsed);
		expect((await local.resolve(issued.sessionToken, { ...cookie, activity: true })).view.expires_at).toBe(
			expiry(Math.min(168, elapsed + 12)),
		);
	}
	await expect(local.resolve(idle.sessionToken, { ...bearer, activity: true })).rejects.toMatchObject({
		code: "unauthorized",
	});
	afterHours(168);
	await expect(local.resolve(issued.sessionToken, { ...cookie, activity: true })).rejects.toMatchObject({
		code: "unauthorized",
	});
}

it("其他实例的续期延长已有流，随后注销会被下一帧和空闲流检查识别", async () => {
	const { local, other, credentials } = await fixture();
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	const start = Date.now();
	const issued = await local.login(credentials, "cookie");
	vi.setSystemTime(start + 12 * hour - 1_000);
	const current = await local.resolve(issued.sessionToken, cookie);
	const stream = await local.bindStream(current.session);
	cleanup.push(stream.close);
	await other.resolve(issued.sessionToken, { ...cookie, activity: true });
	await vi.advanceTimersByTimeAsync(2_000);
	expect(stream.signal.aborted).toBe(false);
	await expect(stream.assertActive()).resolves.toBeUndefined();
	await other.logout(issued.sessionToken);
	await expect(stream.assertActive()).rejects.toMatchObject({ code: "unauthorized" });
	await vi.advanceTimersByTimeAsync(30_000);
	expect(stream.signal.aborted).toBe(true);
});

async function concurrentExchange(driver: Backend) {
	const { member, local, oidc, other, otherOidc, credentials, store, audit } = await fixture(driver);
	vi.useFakeTimers({ toFake: ["Date"] });
	const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
	const jwk = { ...(await exportJWK(publicKey)), kid: "session-test" };
	vi.stubGlobal("fetch", async () => Response.json({ keys: [jwk] }));
	const subject = randomUUID();
	const sign = () =>
		new SignJWT({ azp: "kit-web", typ: "Bearer" })
			.setSubject(subject)
			.setIssuer(issuer)
			.setAudience("kit-api")
			.setIssuedAt()
			.setExpirationTime("5m")
			.setJti(randomUUID())
			.setProtectedHeader({ alg: "RS256", kid: jwk.kid })
			.sign(privateKey);
	await oidc.bind(member.member_id, subject, "admin");
	vi.setSystemTime(Date.now() + 2000);
	const password = await local.login(credentials, "cookie");
	const proof = await sign();
	// 发放末尾的审计失败时，已插入的会话和单次兑换记录必须一起回滚。
	const interrupted = new Error("测试审计写入中断");
	const failedWrite = vi.spyOn(audit, "append").mockRejectedValueOnce(interrupted);
	try {
		await expect(oidc.exchange(proof, "cookie")).rejects.toBe(interrupted);
	} finally {
		failedWrite.mockRestore();
	}
	expect(
		await store.read((manager) =>
			manager.countBy(KitMemberSessionsEntity, { member_id: member.member_id, login_method: "oidc" }),
		),
	).toBe(0);
	const attempts = await Promise.allSettled([oidc.exchange(proof, "cookie"), otherOidc.exchange(proof, "bearer")]);
	const successes = attempts.filter((result) => result.status === "fulfilled");
	expect(successes).toHaveLength(1);
	expect(attempts.find((result) => result.status === "rejected")).toMatchObject({ reason: { code: "unauthorized" } });
	const session = successes[0]!.value;
	const ssoAccess = session.view.session_id ? cookie : bearer;
	const stream = await local.bindStream((await local.resolve(session.sessionToken, ssoAccess)).session);
	cleanup.push(stream.close);
	const separate = await sign();
	const [raced, unbound] = await Promise.allSettled([
		oidc.exchange(separate, "cookie"),
		otherOidc.unbind(member.member_id, "admin"),
	]);
	expect(unbound.status).toBe("fulfilled");
	if (raced.status === "fulfilled")
		await expect(other.resolve(raced.value.sessionToken, cookie)).rejects.toMatchObject({ code: "unauthorized" });
	else expect(raced.reason).toMatchObject({ code: "forbidden" });
	await expect(stream.assertActive()).rejects.toMatchObject({ code: "unauthorized" });
	await otherOidc.bind(member.member_id, subject, "admin");
	await expect(other.resolve(session.sessionToken, ssoAccess)).rejects.toMatchObject({ code: "unauthorized" });
	expect((await local.resolve(password.sessionToken, cookie)).view.member.member_id).toBe(member.member_id);
}
for (const driver of ["sqlite", "mysql", "postgres"] as const) {
	const test = it.skipIf(driver !== "sqlite" && !urls[driver]);
	test(`${driver} 前台活跃可滑动至七天，被动读取不续期，来源不明的旧会话需重新登录`, () => sessionLifetime(driver));
	test(`${driver} 企业凭据只能兑换一次，解绑和并发兑换撤销该绑定的全部会话`, () => concurrentExchange(driver));
}
