import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { get, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import type { KitServices } from "../src/app-env.ts";
import { loadConfig } from "../src/config.ts";
import { KitRequest } from "../src/http/request.ts";
import { controllerContracts } from "../src/http/routes.ts";
import { httpControllers } from "../src/module/http-controllers.ts";
import { BrandingService } from "../src/service/shared/branding.ts";
import { OperationService } from "../src/service/shared/operations.ts";
import { SessionIndexService } from "../src/service/shared/session/session-index.ts";
import { SessionService } from "../src/service/shared/session/sessions.ts";
import { KIT_SERVICES } from "../src/utils/injection-tokens.ts";
import { testConfig } from "./helpers/config.ts";
import { loginHeaders, readLogin, testHeaders } from "./helpers/cookie.ts";
import { connectSessionStream, verifySse } from "./helpers/session-http.ts";

it("默认要求 Realm 配置，显式关闭时可仅用 Kit 密码登录，禁止匿名模式", async () => {
	const directory = await mkdtemp(join(tmpdir(), "kit-auth-mode-"));
	try {
		const local = {
			KIT_GATEWAY: "mock",
			KIT_DATA_DIR: directory,
		};
		const env = {
			...local,
			KIT_OIDC_ISSUER: "https://sso.example.test/realms/kit",
			KIT_OIDC_CLIENT_ID: "kit-web",
			KIT_OIDC_AUDIENCE: "kit-api",
		};
		expect(() => loadConfig({ ...env, KIT_AUTH_MODE: "anonymous" })).toThrow("KIT_AUTH_MODE 无效");
		expect(() => loadConfig(local)).toThrow("KIT_OIDC_ISSUER、KIT_OIDC_CLIENT_ID 和 KIT_OIDC_AUDIENCE 必须一起配置");
		for (const flag of ["KIT_SSO_ENABLED", "KIT_KEYCLOAK_ENABLED"]) {
			expect(loadConfig({ ...local, [flag]: "false" })).toMatchObject({
				authMode: "member",
				passwordLogin: true,
				oidc: undefined,
			});
		}
		expect(loadConfig({ ...env, KIT_SSO_ENABLED: "true", KIT_KEYCLOAK_ENABLED: "false" }).authMode).toBe("oidc");
		const config = loadConfig(env);
		for (const override of [{ authMode: "anonymous" }, { authMode: "member" }, { passwordLogin: "false" }]) {
			const invalidConfig = { ...config, ...override } as unknown as typeof config;
			await expect(createApp(invalidConfig)).rejects.toThrow("员工端登录模式与认证配置不一致");
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

it("生产入口关闭企业登录时拒绝仅配置已停用的管理员令牌", async () => {
	const directory = await mkdtemp(join(tmpdir(), "kit-admin-token-start-"));
	try {
		const result = spawnSync(process.execPath, ["--import", "tsx", "src/bin.ts"], {
			cwd: new URL("../", import.meta.url),
			env: {
				KIT_ENV_FILE: "off",
				KIT_SSO_ENABLED: "false",
				KIT_ADMIN_TOKENS: "retired-token:auditor",
				KIT_GATEWAY: "mock",
				KIT_DB_DRIVER: "sqlite",
				KIT_DATA_DIR: directory,
				PORT: "0",
			},
			encoding: "utf8",
			timeout: 10_000,
		});
		expect(result.error).toBeUndefined();
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("静态管理员令牌已停用");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}, 15_000);

it("生产装配在真实端口提供所有接口，支持 SSE 续传和分块上传限额", async () => {
	const directory = await mkdtemp(join(tmpdir(), "kit-nest-runtime-"));
	try {
		const config = testConfig({
			KIT_GATEWAY: "mock",
			KIT_DB_DRIVER: "sqlite",
			KIT_DATA_DIR: directory,
			KIT_UPLOAD_MAX_BYTES: "8",
			KIT_RATE_LIMIT_RPS: "0",
		});
		const app = await createApp(config);
		let stopping: Promise<void> | undefined;
		try {
			await app.listen(0, "127.0.0.1");
			const address = (app.getHttpServer() as Server).address();
			if (!address || typeof address === "string") throw new Error("NestJS 未监听 TCP 端口");
			const origin = `http://127.0.0.1:${address.port}`;
			const services = app.get<KitServices>(KIT_SERVICES);
			expect(app.get(SessionService)).toBe(services.sessions);
			expect(app.get(SessionIndexService)).toBe(services.sessionIndex);
			expect(app.get(OperationService)).toBe(services.operations);
			expect(services.runner).toBe(services.operations);
			expect(app.get(BrandingService).records).toBe(services.branding);

			const healthReply = vi.spyOn(KitRequest.prototype, "json");
			try {
				const health = await fetch(`${origin}/healthz`);
				expect(health.status).toBe(200);
				expect(await health.json()).toMatchObject({ ok: true, gateway: "mock" });
				const forwarded = await new Promise<number | undefined>((resolve, reject) => {
					get(origin, { path: `${origin}/healthz` }, (response) => {
						response
							.on("error", reject)
							.on("end", () => resolve(response.statusCode))
							.resume();
					}).on("error", reject);
				});
				expect(forwarded).toBe(200);
				const observed = healthReply.mock.contexts.map((request) =>
					request instanceof KitRequest ? request.path : undefined,
				);
				expect(observed).toEqual(["/healthz", "/healthz"]);
			} finally {
				healthReply.mockRestore();
			}

			const published = JSON.parse(await readFile("openapi.json", "utf8")) as {
				paths: Record<string, Record<string, unknown>>;
			};
			const document = await fetch(`${origin}/openapi.json`);
			expect(document.status).toBe(200);
			const current = (await document.json()) as typeof published;
			const devicePath = (path: string) => path.startsWith("/api/kit/device");
			const core = Object.entries(published.paths).filter(([path]) => !devicePath(path));
			const baseline = { paths: Object.fromEntries(core) };
			expect(current.paths).toEqual(baseline.paths);
			expect(current).not.toHaveProperty("components.securitySchemes.DeviceBearer");
			expect(current).not.toHaveProperty("components.schemas.DeviceJob");
			const router = app.getHttpAdapter().getInstance().router as {
				stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }>;
			};
			const active = new Set(
				router.stack.flatMap(({ route }) =>
					route ? Object.keys(route.methods).map((method) => `${method} ${route.path}`) : [],
				),
			);
			expect([...active].some((operation) => operation.includes("/api/kit/device"))).toBe(false);
			const expected = Object.entries(baseline.paths).flatMap(([path, methods]) =>
				Object.keys(methods).map((method) => `${method} ${path.replaceAll(/\{([^}]+)\}/g, ":$1")}`),
			);
			expect(Object.keys(baseline.paths)).toHaveLength(158);
			expect(expected).toHaveLength(194);
			expect(expected).toContain("get /api/admin/provider/settings");
			expect(expected).toContain("put /api/admin/provider/settings");
			expect(expected).toContain("delete /api/admin/provider/settings");
			expect(expected).toContain("post /api/admin/provider/settings/test");
			expect(expected).toContain("get /api/kit/sessions/:sessionId/local-tools");
			expect(expected).not.toContain("put /api/kit/sessions/:sessionId/local-tools");
			expect(expected).toContain("post /api/kit/sessions/:sessionId/local-tools/outputs");
			expect(expected).toContain("post /api/kit/auth/register");
			expect(expected.filter((operation) => !active.has(operation))).toEqual([]);
			const contracts = controllerContracts(httpControllers().routeControllers);
			expect(contracts).toHaveLength(expected.length);
			for (const { method, path, access } of contracts) {
				expect(["public", "member", "admin"], `${method} ${path}`).toContain(access?.kind);
			}

			const credentials = { username: "nest-runtime", password: `Kit1!${randomBytes(18).toString("base64url")}` };
			await services.members.create({ ...credentials, display_name: "Nest runtime", password_mode: "custom" }, "test");
			const login = async () =>
				readLogin(
					await fetch(`${origin}/api/kit/auth/login`, {
						method: "POST",
						headers: { ...loginHeaders, "content-type": "application/json" },
						body: JSON.stringify(credentials),
					}),
				);
			const primary = await login();
			const observer = await login();
			const member = await fetch(`${origin}/api/admin/members`, {
				headers: { authorization: `Bearer ${primary.credential}` },
			});
			expect(member.status).toBe(403);
			expect(await member.json()).toMatchObject({ error: { code: "forbidden" } });
			const session = await services.sessions.create({
				subjectId: primary.member.member_id,
				agentSlug: "assistant",
				remoteAgentId: "agent_mock_assistant",
			});
			await verifySse(services, origin, session.session_id, primary.credential, observer.credential);

			const form = new FormData();
			form.set("file", new File([new Uint8Array(8192)], "test.dat"));
			const payload = new Response(form);
			const result = await fetch(`${origin}/api/kit/files`, {
				method: "POST",
				body: payload.body,
				duplex: "half",
				headers: {
					...testHeaders(observer.credential),
					"content-type": payload.headers.get("content-type")!,
				},
			});
			expect(result.status).toBe(413);
			expect(await result.json()).toMatchObject({ error: { code: "invalid_request" } });

			const stream = await connectSessionStream(
				new URL(`/api/kit/sessions/${session.session_id}/stream`, origin),
				observer.credential,
			);
			try {
				expect((await stream.next())?.event).toBe("ready");
				const started = performance.now();
				stopping = app.close();
				await stopping;
				expect(performance.now() - started).toBeLessThan(4_000);
				expect(await stream.next().catch(() => undefined)).toBeUndefined();
			} finally {
				await stream.close();
			}
		} finally {
			await (stopping ?? app.close());
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}, 15_000);
