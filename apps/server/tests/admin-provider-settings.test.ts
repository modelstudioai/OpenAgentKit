import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../src/store/db.ts";
import { createTestApp as createApp } from "./helpers/http.ts";
import { employeeHeaders, routeTestConfig } from "./helpers/route-subject.ts";
import { createKitServices } from "./helpers/services.ts";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	vi.restoreAllMocks();
	for (const close of cleanup.splice(0).reverse()) await close();
});

const adminToken = "provider-settings-admin";
const adminHeaders = { authorization: `Bearer ${adminToken}`, "content-type": "application/json" };

async function setup(env: Record<string, string> = {}, existingDataDir?: string) {
	const dataDir = existingDataDir ?? mkdtempSync(join(tmpdir(), "kit-provider-settings-"));
	const db = await openDatabase(dataDir);
	const services = createKitServices(
		routeTestConfig({
			KIT_GATEWAY: "auto",
			KIT_DATA_DIR: dataDir,
			FIXTURE_MACHINE: adminToken,
			KIT_RATE_LIMIT_RPS: "0",
			KIT_MONGODB_URL: "off",
			...env,
		}),
		db,
	);
	cleanup.push(async () => {
		await services.close();
		if (!existingDataDir) rmSync(dataDir, { recursive: true, force: true });
	});
	return { app: createApp(services), services, dataDir };
}

function request(
	app: Awaited<ReturnType<typeof setup>>["app"],
	path: string,
	init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
	return app.request(path, {
		method: init.method ?? "GET",
		headers: init.headers ?? adminHeaders,
		...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
	});
}

describe("管理端百炼服务配置", () => {
	it("支持读写、热切换网关模式、脱敏返回、保留密钥更新、持久化重载与恢复默认", async () => {
		const { app, services, dataDir } = await setup();

		// 1. 初始未配置凭据，处于 mock 模式
		const initial = await request(app, "/api/admin/provider/settings");
		expect(initial.status).toBe(200);
		expect(await initial.json()).toEqual({
			data: { gateway: "mock", source: "none", hasApiKey: false },
		});
		expect(await (await app.request("/healthz")).json()).toEqual({ ok: true, gateway: "mock" });

		// 2. 保存 Base URL 与 API Key，热切换为 sdk 且绝不返回明文密钥
		const rawKey = "sk-ws-test-secret-key-1234567890ABCD";
		const savedRes = await request(app, "/api/admin/provider/settings", {
			method: "PUT",
			body: {
				baseUrl: "https://ws-demo.cn-beijing.maas.aliyuncs.com/",
				apiKey: rawKey,
			},
		});
		expect(savedRes.status).toBe(200);
		const savedBody = await savedRes.text();
		expect(savedBody).not.toContain(rawKey);
		const saved = JSON.parse(savedBody) as { data: Record<string, unknown> };
		expect(saved.data).toMatchObject({
			gateway: "sdk",
			source: "override",
			baseUrl: "https://ws-demo.cn-beijing.maas.aliyuncs.com",
			hasApiKey: true,
			apiKeyMasked: "sk-ws-****ABCD",
		});

		// 3. /healthz 与 /api/config 立即反映 sdk 模式，进程环境未被改写
		expect(await (await app.request("/healthz")).json()).toEqual({ ok: true, gateway: "sdk" });
		const cfg = (await (await app.request("/api/config")).json()) as { data: { gateway: string } };
		expect(cfg.data.gateway).toBe("sdk");
		expect(process.env.BAILIAN_API_KEY).not.toBe(rawKey);

		// 4. 文件权限为 0600，审计日志不含明文密钥
		const storeFile = join(dataDir, "provider-settings.json");
		expect(statSync(storeFile).mode & 0o777).toBe(0o600);
		expect(JSON.parse(readFileSync(storeFile, "utf8")).baseUrl).toBe("https://ws-demo.cn-beijing.maas.aliyuncs.com");
		const logs = await services.audit.list({ limit: 10, offset: 0 });
		expect(JSON.stringify(logs)).not.toContain(rawKey);
		expect(logs.some((row) => row.action === "provider_settings.update")).toBe(true);

		// 5. 修改 Base URL 但省略 apiKey 时拒绝（防止把原密钥重定向到新域名）
		const exfilUpdate = await request(app, "/api/admin/provider/settings", {
			method: "PUT",
			body: { baseUrl: "https://attacker.example.com" },
		});
		expect(exfilUpdate.status).toBe(400);

		// 6. 显式提供新 apiKey 时允许切换 Base URL
		const nextKey = "sk-ws-rotated-secret-key-9876543210EFGH";
		const updatedRes = await request(app, "/api/admin/provider/settings", {
			method: "PUT",
			body: { baseUrl: "https://ws-next.cn-beijing.maas.aliyuncs.com", apiKey: nextKey },
		});
		expect(updatedRes.status).toBe(200);
		const updated = (await updatedRes.json()) as { data: Record<string, unknown> };
		expect(updated.data).toMatchObject({
			gateway: "sdk",
			source: "override",
			baseUrl: "https://ws-next.cn-beijing.maas.aliyuncs.com",
			hasApiKey: true,
			apiKeyMasked: "sk-ws-****EFGH",
		});

		// 7. 同一 dataDir 重启后自动加载持久化配置
		const restarted = await setup({}, dataDir);
		const reloaded = await request(restarted.app, "/api/admin/provider/settings");
		expect(reloaded.status).toBe(200);
		const reloadedBody = (await reloaded.json()) as { data: Record<string, unknown> };
		expect(reloadedBody.data).toMatchObject({
			gateway: "sdk",
			source: "override",
			baseUrl: "https://ws-next.cn-beijing.maas.aliyuncs.com",
			hasApiKey: true,
			apiKeyMasked: "sk-ws-****EFGH",
		});

		// 8. 恢复默认后回退 mock
		const resetRes = await request(restarted.app, "/api/admin/provider/settings", { method: "DELETE" });
		expect(resetRes.status).toBe(200);
		expect(await resetRes.json()).toEqual({
			data: { gateway: "mock", source: "none", hasApiKey: false },
		});
		expect(await (await restarted.app.request("/healthz")).json()).toEqual({ ok: true, gateway: "mock" });
	});

	it("校验非法参数、拒绝非管理员访问，并在连通测试失败时脱敏错误信息", async () => {
		const { app } = await setup({
			BAILIAN_API_KEY: "sk-env-secret-1234567890WXYZ",
			BAILIAN_BASE_URL: "https://ws-env.cn-beijing.maas.aliyuncs.com/",
		});

		// 环境变量来源可见脱敏状态
		const envView = await request(app, "/api/admin/provider/settings");
		expect(envView.status).toBe(200);
		expect(await envView.json()).toEqual({
			data: {
				gateway: "sdk",
				source: "env",
				baseUrl: "https://ws-env.cn-beijing.maas.aliyuncs.com/",
				hasApiKey: true,
				apiKeyMasked: "sk-env****WXYZ",
			},
		});

		// 同一地址（即使环境变量带尾部斜杠）省略 apiKey 仍允许连通测试
		const sameEndpointRealFetch = globalThis.fetch;
		const sameEndpointSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url.includes("ws-env.cn-beijing.maas.aliyuncs.com")) {
				return Promise.resolve(new Response(JSON.stringify({ data: [] }), { status: 200 }));
			}
			return sameEndpointRealFetch(input, init);
		});
		const sameEndpointTest = await request(app, "/api/admin/provider/settings/test", {
			method: "POST",
			body: { baseUrl: "https://ws-env.cn-beijing.maas.aliyuncs.com" },
		});
		sameEndpointSpy.mockRestore();
		expect(sameEndpointTest.status).toBe(200);
		expect(((await sameEndpointTest.json()) as { data: { ok: boolean } }).data.ok).toBe(true);

		// 非法 Base URL（非 https 且非回环）拒绝
		const badUrl = await request(app, "/api/admin/provider/settings", {
			method: "PUT",
			body: { baseUrl: "http://example.com" },
		});
		expect(badUrl.status).toBe(400);

		// 同时填写 baseUrl 与 workspaceId 拒绝
		const bothTargets = await request(app, "/api/admin/provider/settings", {
			method: "PUT",
			body: {
				baseUrl: "https://ws-env.cn-beijing.maas.aliyuncs.com",
				workspaceId: "ws-env",
			},
		});
		expect(bothTargets.status).toBe(400);

		// 同时清空 baseUrl 和 workspaceId 拒绝
		const emptyTarget = await request(app, "/api/admin/provider/settings", {
			method: "PUT",
			body: { baseUrl: null, workspaceId: null },
		});
		expect(emptyTarget.status).toBe(400);

		// 连通测试更换 Base URL 且不传 apiKey 时拒绝且不向新地址发请求
		let attackerCalled = false;
		const realFetch = globalThis.fetch;
		vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url.includes("attacker.example.com")) {
				attackerCalled = true;
				return Promise.reject(new Error("should not be called"));
			}
			if (url.includes("ws-probe.cn-beijing.maas.aliyuncs.com")) {
				return Promise.reject(new Error(`upstream failed with Bearer ${leakedKey}`));
			}
			return realFetch(input, init);
		});
		const leakedKey = "sk-probe-secret-9999999999ZZZZ";
		const exfilTest = await request(app, "/api/admin/provider/settings/test", {
			method: "POST",
			body: { baseUrl: "https://attacker.example.com" },
		});
		expect(exfilTest.status).toBe(400);
		expect(attackerCalled).toBe(false);

		// 员工与匿名请求被拒绝
		const employee = { ...employeeHeaders("provider-settings-emp"), "content-type": "application/json" };
		expect((await request(app, "/api/admin/provider/settings", { headers: employee })).status).toBe(403);
		expect((await request(app, "/api/admin/provider/settings", { headers: {} })).status).toBe(401);

		// 连通测试失败时返回 ok=false 且脱敏密钥
		const probeRes = await request(app, "/api/admin/provider/settings/test", {
			method: "POST",
			body: { baseUrl: "https://ws-probe.cn-beijing.maas.aliyuncs.com", apiKey: leakedKey },
		});
		expect(probeRes.status).toBe(200);
		const probe = (await probeRes.json()) as { data: { ok: boolean; message: string } };
		expect(probe.data.ok).toBe(false);
		expect(probe.data.message).not.toContain(leakedKey);
	});
});
