import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { createKitServices } from "../src/services/index.ts";
import { openDatabase } from "../src/store/db.ts";
import { testConfig } from "./helpers/config.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});

const adminToken = "webhook-settings-admin";
const auditorToken = "webhook-settings-auditor";
const adminHeaders = { authorization: `Bearer ${adminToken}`, "content-type": "application/json" };
const auditorHeaders = { authorization: `Bearer ${auditorToken}`, "content-type": "application/json" };

function setup(withBailian = false) {
	const dataDir = mkdtempSync(join(tmpdir(), "kit-webhook-settings-"));
	cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
	const db = openDatabase(dataDir);
	cleanup.push(() => db.close());
	const services = createKitServices(
		testConfig({
			KIT_GATEWAY: "mock",
			KIT_DATA_DIR: dataDir,
			ADMIN_TOKEN: adminToken,
			KIT_ADMIN_TOKENS: `${auditorToken}:auditor`,
			KIT_RATE_LIMIT_RPS: "0",
			...(withBailian
				? { BAILIAN_API_KEY: "sk-test-key", BAILIAN_BASE_URL: "https://example.test/api/v1/agentstudio" }
				: {}),
		}),
		db,
	);
	return { app: createApp(services), services, db, dataDir };
}

function request(
	app: ReturnType<typeof setup>["app"],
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
		cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
		const db = openDatabase(dataDir);
		cleanup.push(() => db.close());
		const services = createKitServices(
			testConfig({
				KIT_GATEWAY: "mock",
				KIT_DATA_DIR: dataDir,
				ADMIN_TOKEN: adminToken,
				KIT_WEBHOOK_PUBLIC_URL: "https://kit.example.com",
			}),
			db,
		);
		const app = createApp(services);
		const shown = await request(app, "/api/admin/webhook");
		expect(shown.status).toBe(200);
		expect(await shown.json()).toEqual({ data: { status: "unconfigured" } });
		const posted = await app.request("/api/kit/webhooks/bailian", { method: "POST", body: "{}" });
		expect(posted.status).toBe(404);
	});

	it("未配置时返回未配置，管理端写入一律拒绝", async () => {
		const { app } = setup();
		const initial = await request(app, "/api/admin/webhook");
		expect(initial.status).toBe(200);
		expect(await initial.json()).toEqual({ data: { status: "unconfigured" } });

		const rejected = await request(app, "/api/admin/webhook", {
			method: "PUT",
			body: { publicUrl: "https://kit.example.com" },
		});
		expect(rejected.status).toBe(409);

		const readOnly = await request(app, "/api/admin/webhook", {
			method: "PUT",
			headers: auditorHeaders,
			body: { publicUrl: "https://kit.example.com" },
		});
		expect(readOnly.status).toBe(403);
	});

	it("环境变量里的地址只读展示，PUT 不登记", async () => {
		const { app, services, db } = setup(true);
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

	it("刷新后仍返回同一回调地址的探测失败", async () => {
		const { app, services, dataDir } = setup(true);
		services.config.webhookPublicUrl = "https://kit.example.com";
		services.config.webhookSigningSecret = "whsec_YWI=";
		services.config.sessionMessageSync = true;
		writeFileSync(
			join(dataDir, "webhook-endpoint.json"),
			JSON.stringify({
				publicUrl: "https://kit.example.com",
				url: "https://kit.example.com/api/kit/webhooks/bailian",
				id: "we_1",
				signingSecret: "whsec_YWI=",
				status: "error",
				detail: "连通失败：HTTP 500",
				checkedAt: "2026-12-01T00:00:00.000Z",
			}),
		);
		const shown = await request(app, "/api/admin/webhook");
		expect(await shown.json()).toEqual({
			data: {
				publicUrl: "https://kit.example.com",
				callbackUrl: "https://kit.example.com/api/kit/webhooks/bailian",
				status: "error",
				detail: "连通失败：HTTP 500",
				checkedAt: "2026-12-01T00:00:00.000Z",
			},
		});
	});
});
