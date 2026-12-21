import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrandingViewSchema, KitRuntimeConfigSchema } from "@openagentkit/sdk/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/store/db.ts";
import { testConfig } from "./helpers/config.ts";
import { historicalSqlite } from "./helpers/historical-sqlite.ts";
import { createTestApp as createApp } from "./helpers/http.ts";
import { createKitServices } from "./helpers/services.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});

const adminToken = "branding-admin";
const retiredToken = "retired-branding-token";
const adminHeaders = { authorization: `Bearer ${adminToken}`, "content-type": "application/json" };
const retiredHeaders = { authorization: `Bearer ${retiredToken}`, "content-type": "application/json" };

async function setup() {
	const dataDir = mkdtempSync(join(tmpdir(), "kit-branding-"));
	cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
	const db = await openDatabase(dataDir);
	cleanup.push(() => db.close());
	const services = createKitServices(
		testConfig({
			KIT_GATEWAY: "mock",
			KIT_DATA_DIR: dataDir,
			FIXTURE_MACHINE: adminToken,
			FIXTURE_MACHINES: `${retiredToken}:auditor`,
			KIT_RATE_LIMIT_RPS: "0",
		}),
		db,
	);
	return { app: createApp(services), services, db };
}

async function request(
	app: Awaited<ReturnType<typeof setup>>["app"],
	path: string,
	init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
	const form = init.body instanceof FormData;
	return app.request(path, {
		method: init.method ?? "GET",
		headers: init.headers ?? (form ? { authorization: `Bearer ${adminToken}` } : adminHeaders),
		...(init.body === undefined ? {} : { body: form ? (init.body as FormData) : JSON.stringify(init.body) }),
	});
}

async function view(response: Response) {
	return BrandingViewSchema.parse(((await response.json()) as { data: unknown }).data);
}

describe("员工端品牌配置", () => {
	it("默认公开配置返回产品名；管理员保存 URL 后立即反映到 /api/config", async () => {
		const { app } = await setup();
		const initial = await view(await request(app, "/api/admin/branding"));
		expect(initial.productName).toBe("OpenAgentKit");
		expect(initial.logoUrl).toBeUndefined();

		const saved = await request(app, "/api/admin/branding", {
			method: "PUT",
			body: { productName: "  员工工作台  ", logoUrl: "/brand/kit-logo.svg" },
		});
		expect(saved.status).toBe(200);
		expect(await view(saved)).toMatchObject({ productName: "员工工作台", logoUrl: "/brand/kit-logo.svg" });

		const runtime = KitRuntimeConfigSchema.parse(
			((await (await request(app, "/api/config", { headers: {} })).json()) as { data: unknown }).data,
		);
		expect(runtime.branding).toMatchObject({ productName: "员工工作台", logoUrl: "/brand/kit-logo.svg" });
	});

	it.each([
		{
			scenario: "系统写入的旧默认名称",
			updatedBy: null,
			logoUrl: null,
			expectedName: "OpenAgentKit",
		},
		{
			scenario: "管理员保存的同名品牌及 Logo",
			updatedBy: "admin:branding",
			logoUrl: "/brand/team-logo.svg",
			expectedName: "OpenAgentPack Kit",
		},
	])("升级旧库时正确处理$scenario", async ({ updatedBy, logoUrl, expectedName }) => {
		const dataDir = mkdtempSync(join(tmpdir(), "kit-branding-upgrade-"));
		cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
		const previous = historicalSqlite(dataDir, "030_branding_logo");
		try {
			previous
				.prepare("UPDATE kit_branding SET product_name = ?, logo_url = ?, updated_by = ? WHERE id = 1")
				.run("OpenAgentPack Kit", logoUrl, updatedBy);
		} finally {
			previous.close();
		}
		const upgraded = await openDatabase(dataDir);
		cleanup.push(() => upgraded.close());
		expect(upgraded.prepare("SELECT product_name, logo_url, updated_by FROM kit_branding WHERE id = 1").get()).toEqual({
			product_name: expectedName,
			logo_url: logoUrl,
			updated_by: updatedBy,
		});
	});

	it("上传 Logo 后由公开图片接口提供；省略 logoUrl 保持上传，null 清除", async () => {
		const { app, services } = await setup();
		const form = new FormData();
		form.append(
			"file",
			new File(["<svg xmlns='http://www.w3.org/2000/svg'></svg>"], "logo.svg", { type: "image/svg+xml" }),
		);
		const uploaded = await request(app, "/api/admin/branding/logo", { method: "POST", body: form });
		expect(uploaded.status).toBe(201);
		const viewAfterUpload = await view(uploaded);
		expect(viewAfterUpload.logoUrl).toMatch(/^\/api\/branding\/logo\?v=[0-9a-f]+$/);

		const image = await request(app, "/api/branding/logo", { headers: {} });
		expect(image.status).toBe(200);
		expect(image.headers.get("content-type")).toBe("image/svg+xml");
		expect(await image.text()).toContain("<svg");

		const kept = await view(
			await request(app, "/api/admin/branding", { method: "PUT", body: { productName: "保留上传 Logo" } }),
		);
		expect(kept.logoUrl).toBe(viewAfterUpload.logoUrl);
		expect(await services.branding.getLogoMeta()).not.toBeNull();

		const echoed = await view(
			await request(app, "/api/admin/branding", {
				method: "PUT",
				body: { productName: "回传上传地址", logoUrl: `https://api.example.test${viewAfterUpload.logoUrl}` },
			}),
		);
		expect(echoed.logoUrl).toBe(viewAfterUpload.logoUrl);
		expect(await services.branding.getLogoMeta()).not.toBeNull();

		const cleared = await view(
			await request(app, "/api/admin/branding", {
				method: "PUT",
				body: { productName: "清除 Logo", logoUrl: null },
			}),
		);
		expect(cleared.logoUrl).toBeUndefined();
		expect((await request(app, "/api/branding/logo", { headers: {} })).status).toBe(404);
	});

	// 上传是图片输入边界；直接打开 SVG 不能变成拥有站点权限的活动文档。
	it("公开 SVG 保留图片内容，并通过响应策略隔离脚本、外部资源与同源权限", async () => {
		const { app } = await setup();
		const svg =
			'<svg xmlns="http://www.w3.org/2000/svg" onload="document.documentElement.dataset.executed=1"><rect width="16" height="16" /></svg>';
		const form = new FormData();
		form.append("file", new File([svg], "logo.svg", { type: "image/svg+xml" }));
		const uploaded = await request(app, "/api/admin/branding/logo", { method: "POST", body: form });
		expect(uploaded.status).toBe(201);
		const saved = await view(uploaded);
		expect(saved.logoUrl).toBeDefined();
		const image = await request(app, saved.logoUrl as string, { headers: {} });
		expect(image.status).toBe(200);
		expect(image.headers.get("content-type")).toBe("image/svg+xml");
		const policies = image.headers
			.get("content-security-policy")
			?.split(";")
			.map((part) => part.trim());
		expect(policies).toEqual(
			expect.arrayContaining(["sandbox", "default-src 'none'", "base-uri 'none'", "form-action 'none'"]),
		);
		expect(image.headers.get("x-content-type-options")).toBe("nosniff");
		expect(await image.text()).toBe(svg);
	});

	it("非法 URL、文件类型和停用的令牌被拒", async () => {
		const { app, services, db } = await setup();
		const invalid = await request(app, "/api/admin/branding", {
			method: "PUT",
			body: { productName: "品牌", logoUrl: "javascript:alert(1)" },
		});
		expect(invalid.status).toBe(400);

		const invalidFile = new FormData();
		invalidFile.append("file", new File(["not an image"], "logo.txt", { type: "text/plain" }));
		expect((await request(app, "/api/admin/branding/logo", { method: "POST", body: invalidFile })).status).toBe(400);

		const retired = await request(app, "/api/admin/branding", {
			method: "PUT",
			headers: retiredHeaders,
			body: { productName: "停用令牌提交的品牌" },
		});
		expect(retired.status).toBe(403);
		expect((await services.branding.get()).product_name).toBe("OpenAgentKit");

		await request(app, "/api/admin/branding", { method: "PUT", body: { productName: "品牌" } });
		const row = db
			.prepare("SELECT action, target FROM kit_audit WHERE action = 'branding.update' ORDER BY id DESC LIMIT 1")
			.get() as { action: string; target: string } | undefined;
		expect(row).toEqual({ action: "branding.update", target: "employee-web" });
	});
});
