import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../src/store/db.ts";
import { testConfig } from "./helpers/config.ts";
import { createTestApp as createApp } from "./helpers/http.ts";
import { employeeHeaders, routeTestConfig } from "./helpers/route-subject.ts";
import { createKitServices } from "./helpers/services.ts";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	vi.restoreAllMocks();
	for (const close of cleanup.splice(0).reverse()) await close();
});

const adminToken = "webhook-settings-admin";
const adminHeaders = { authorization: `Bearer ${adminToken}`, "content-type": "application/json" };

async function setup(withBailian = false) {
	const dataDir = mkdtempSync(join(tmpdir(), "kit-webhook-settings-"));
	const db = await openDatabase(dataDir);
	const services = createKitServices(
		routeTestConfig({
			KIT_GATEWAY: "mock",
			KIT_DATA_DIR: dataDir,
			FIXTURE_MACHINE: adminToken,
			KIT_RATE_LIMIT_RPS: "0",
			KIT_MONGODB_URL: "off",
			...(withBailian
				? { BAILIAN_API_KEY: "sk-test-key", BAILIAN_BASE_URL: "https://example.test/api/v1/agentstudio" }
				: {}),
		}),
		db,
	);
	cleanup.push(async () => {
		await services.close();
		rmSync(dataDir, { recursive: true, force: true });
	});
	return { app: createApp(services), services, db, dataDir };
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

describe("管理端回调地址", () => {
	it("stream 模式即使填写公网地址，管理端仍是未配置，回调路由不存在", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "kit-webhook-settings-stream-"));
		const db = await openDatabase(dataDir);
		const services = createKitServices(
			testConfig({
				KIT_GATEWAY: "mock",
				KIT_DATA_DIR: dataDir,
				FIXTURE_MACHINE: adminToken,
				KIT_WEBHOOK_PUBLIC_URL: "https://kit.example.com",
				KIT_MONGODB_URL: "off",
			}),
			db,
		);
		cleanup.push(async () => {
			await services.close();
			rmSync(dataDir, { recursive: true, force: true });
		});
		const app = createApp(services);
		const shown = await request(app, "/api/admin/webhook");
		expect(shown.status).toBe(200);
		expect(await shown.json()).toEqual({ data: { status: "unconfigured" } });
		const posted = await app.request("/api/kit/webhooks/bailian", { method: "POST", body: "{}" });
		expect(posted.status).toBe(404);
	});

	it("未配置时返回未配置，管理端写入一律拒绝", async () => {
		const { app } = await setup();
		const initial = await request(app, "/api/admin/webhook");
		expect(initial.status).toBe(200);
		expect(await initial.json()).toEqual({ data: { status: "unconfigured" } });

		const rejected = await request(app, "/api/admin/webhook", {
			method: "PUT",
			body: { publicUrl: "https://kit.example.com" },
		});
		expect(rejected.status).toBe(409);

		const employee = { ...employeeHeaders("webhook-employee"), "content-type": "application/json" };
		expect((await request(app, "/api/admin/webhook", { headers: employee })).status).toBe(403);
		const forbidden = await request(app, "/api/admin/webhook", {
			method: "PUT",
			headers: employee,
			body: { publicUrl: "https://kit.example.com" },
		});
		expect(forbidden.status).toBe(403);
	});

	it("环境变量里的地址只读展示，PUT 不登记", async () => {
		const { app, services, db } = await setup(true);
		services.config.webhookPublicUrl = "https://kit.example.com";
		services.config.webhookSigningSecret = "whsec_YWI=";
		services.config.sessionMessageSync = true;
		const shown = await request(app, "/api/admin/webhook");
		expect(await shown.json()).toMatchObject({
			data: {
				publicUrl: "https://kit.example.com",
				callbackUrl: "https://kit.example.com/api/kit/webhooks/bailian",
				status: "active",
			},
		});
		const saved = await request(app, "/api/admin/webhook", {
			method: "PUT",
			body: { publicUrl: "https://other.example.com" },
		});
		expect(saved.status).toBe(409);
		expect(services.config.webhookPublicUrl).toBe("https://kit.example.com");
		const row = db.prepare("SELECT action FROM kit_audit WHERE action = 'webhook.update'").get();
		expect(row).toBeUndefined();
	});

	it("刷新后仍返回同一回调地址的探测失败，登记保持 active", async () => {
		const { app, services, dataDir } = await setup(true);
		services.config.webhookPublicUrl = "https://kit.example.com";
		services.config.webhookSigningSecret = "whsec_YWI=";
		services.config.sessionMessageSync = true;
		writeFileSync(
			join(dataDir, "webhook-endpoint.json"),
			JSON.stringify({
				version: 1,
				entries: [
					{
						publicUrl: "https://kit.example.com",
						url: "https://kit.example.com/api/kit/webhooks/bailian",
						id: "we_1",
						signingSecret: "whsec_YWI=",
						serviceUrl: "https://example.test/api/v1/agentstudio",
						status: "active",
						probeStatus: "failed",
						detail: "连通失败：HTTP 500",
						checkedAt: "2026-12-01T00:00:00.000Z",
					},
				],
			}),
		);
		const shown = await request(app, "/api/admin/webhook");
		expect(await shown.json()).toEqual({
			data: {
				publicUrl: "https://kit.example.com",
				callbackUrl: "https://kit.example.com/api/kit/webhooks/bailian",
				status: "active",
				probeStatus: "failed",
				detail: "连通失败：HTTP 500",
				checkedAt: "2026-12-01T00:00:00.000Z",
			},
		});
	});

	it("Mock 或 stream 模式直接调用测试接口不发云端请求", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "kit-webhook-settings-mock-test-"));
		const db = await openDatabase(dataDir);
		const services = createKitServices(
			testConfig({
				KIT_GATEWAY: "mock",
				KIT_DATA_DIR: dataDir,
				FIXTURE_MACHINE: adminToken,
				KIT_WEBHOOK_PUBLIC_URL: "https://kit.example.com",
				BAILIAN_API_KEY: "sk-test-key",
				BAILIAN_BASE_URL: "https://example.test/api/v1/agentstudio",
				KIT_MONGODB_URL: "off",
			}),
			db,
		);
		cleanup.push(async () => {
			await services.close();
			rmSync(dataDir, { recursive: true, force: true });
		});
		writeFileSync(
			join(dataDir, "webhook-endpoint.json"),
			JSON.stringify({
				version: 1,
				entries: [
					{
						publicUrl: "https://kit.example.com",
						url: "https://kit.example.com/api/kit/webhooks/bailian",
						id: "we_1",
						signingSecret: "whsec_YWI=",
						serviceUrl: "https://example.test/api/v1/agentstudio",
						status: "active",
					},
				],
			}),
		);
		const app = createApp(services);
		const posted = await request(app, "/api/admin/webhook/test", { method: "POST" });
		expect(posted.status).toBe(409);
		expect(await posted.json()).toMatchObject({ error: { message: expect.stringMatching(/Mock|回调同步/) } });
	});
});
