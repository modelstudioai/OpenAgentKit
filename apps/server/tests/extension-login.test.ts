import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createApp, type LoginExtension } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { registerLogins } from "../src/service/shared/auth-sources.ts";
import { ExampleProvider } from "./fixtures/example-provider.ts";

const origin = "http://localhost:5173";
const issuer = "https://login.example.test/identity";
const legacy = "https://login.example.test/realms/default";
const secret = randomUUID();
const extension: LoginExtension = {
	id: "example",
	label: "Example",
	roles: ["member", "admin"],
	provider: new ExampleProvider(issuer, origin, secret),
};
const options = {
	KIT_GATEWAY: "mock",
	KIT_OIDC_ISSUER: legacy,
	KIT_OIDC_CLIENT_ID: "original",
	KIT_OIDC_AUDIENCE: "server",
	KIT_OIDC_CLIENT_TYPE: "confidential",
	KIT_OIDC_CLIENT_SECRET: randomUUID(),
	KIT_OIDC_REDIRECT_URIS: origin + "/",
	KIT_CORS_ORIGINS: origin,
};
it("注册不能覆盖内置、复用签发方、绕过双组或跨端自动登录", () => {
	const config = loadConfig(options);
	expect(registerLogins(config, [])).toBe(config);
	for (const entry of [
		{ ...extension, id: "keycloak" },
		{ ...extension, provider: new ExampleProvider(legacy, origin, secret) },
		{ ...extension, roles: ["member"] as const, automatic: ["admin"] as const },
	]) {
		expect(() =>
			registerLogins(config, [
				{ ...entry, roles: [...entry.roles], automatic: entry.automatic ? [...entry.automatic] : undefined },
			]),
		).toThrow();
	}
	expect(() => registerLogins({ ...config, oidc: { ...config.oidc!, legacyDualGroup: true } }, [extension])).toThrow();
});
it("旧客户端仍取内置，扩展交易拒绝错源、错端、重放和未授权组", async () => {
	const dir = mkdtempSync(join(tmpdir(), "kit-provider-"));
	const config = loadConfig({ ...options, KIT_DATA_DIR: dir });
	const provider = new ExampleProvider(issuer, origin, secret);
	const app = await createApp(config, [{ ...extension, provider }]);
	const request = globalThis.fetch;
	try {
		await app.listen(0, "127.0.0.1");
		const url = await app.getUrl();
		const upstream = vi.fn(async () => Response.json({ access_token: "mock", id_token: "mock" }));
		vi.stubGlobal("fetch", upstream);
		const data = await (await request(url + "/api/config")).text();
		expect(data).not.toContain(secret);
		expect(data).not.toContain("/owners");
		expect(data).not.toContain("/token");
		const post = (path: string, id: string | undefined, body: object, cookie = "") =>
			request(url + "/api/" + path, {
				method: "POST",
				headers: {
					origin,
					"x-kit-protocol-version": "3.0.0",
					"x-kit-session": "cookie",
					"content-type": "application/json",
					cookie,
					...(id ? { "x-kit-auth-source": id } : {}),
				},
				body: JSON.stringify(body),
			});
		const start = "kit/auth/oidc/start";
		const redirect_uri = origin + "/";
		const original = await post(start, undefined, { redirect_uri });
		expect(await original.json()).toMatchObject({ data: { authorization_url: expect.stringContaining(legacy) } });
		expect((await post(start, "unknown", { redirect_uri })).status).toBe(403);
		expect((await post("admin/auth/oidc/start", "keycloak", { redirect_uri: origin + "/admin/" })).status).toBe(403);
		const flow = await post(start, "example", { redirect_uri });
		const cookie = flow.headers.getSetCookie()[0]!.split(";")[0]!;
		const { data: started } = (await flow.json()) as { data: { state: string; authorization_url: string } };
		expect(started.authorization_url).toContain(issuer + "/auth?");
		const body = { state: started.state, code: randomUUID(), redirect_uri };
		const finish = "kit/auth/oidc/complete";
		expect((await post(finish, "keycloak", body, cookie)).status).toBe(401);
		expect(
			(await post("admin/auth/oidc/complete", "example", { ...body, redirect_uri: origin + "/admin/" }, cookie)).status,
		).toBe(401);
		expect(upstream).not.toHaveBeenCalled();
		vi.spyOn(provider, "verify").mockResolvedValue({
			subject: "user",
			subjectKey: provider.keyOf("user"),
			tokenKey: provider.keyOf(randomUUID()),
			issuedAt: Date.now(),
			expiresAt: new Date(Date.now() + 60000).toISOString(),
			profile: {},
			groups: ["/owners"],
		});
		vi.spyOn(provider, "verifyIdToken").mockResolvedValue({});
		expect((await post(finish, "example", body, cookie)).status).toBe(403);
		expect((await post(finish, "example", body, cookie)).status).toBe(401);
		expect(upstream).toHaveBeenCalledTimes(1);
	} finally {
		vi.unstubAllGlobals();
		await app.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
