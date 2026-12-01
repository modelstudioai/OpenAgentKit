import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { devWebUrl, webDistDir } from "./paths.ts";
import { resolveStaticFile, startStaticServer } from "./web-server.ts";

describe("静态文件", () => {
	const root = mkdtempSync(join(tmpdir(), "kit-desktop-web-"));
	mkdirSync(root, { recursive: true });
	writeFileSync(join(root, "index.html"), "<p>chat</p>");
	writeFileSync(join(root, "app.js"), "export {}");
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	test("根路径和未知路由回到 index.html", () => {
		expect(resolveStaticFile(root, "/")).toBe(join(root, "index.html"));
		expect(resolveStaticFile(root, "/chat")).toBe(join(root, "index.html"));
	});

	test("能读到真实资源，缺失资源和越界路径不回落", () => {
		expect(resolveStaticFile(root, "/app.js")).toBe(join(root, "app.js"));
		expect(resolveStaticFile(root, "/missing.js")).toBeNull();
		expect(resolveStaticFile(root, "/../package.json")).toBeNull();
		expect(resolveStaticFile(root, "/%2e%2e/%2e%2e/package.json")).toBeNull();
	});

	test("只在 127.0.0.1 上提供页面", async () => {
		const server = await startStaticServer(root);
		try {
			expect(server.url.startsWith("http://127.0.0.1:")).toBe(true);
			const page = await fetch(server.url);
			expect(await page.text()).toBe("<p>chat</p>");
			const asset = await fetch(new URL("/app.js", server.url));
			expect(asset.headers.get("content-type")).toContain("javascript");
			const missing = await fetch(new URL("/missing.js", server.url));
			expect(missing.status).toBe(404);
		} finally {
			await server.close();
		}
	});
});

test("开发地址跟随体验页端口，安装包里的网页在 resources/web", () => {
	expect(devWebUrl()).toBe("http://localhost:5173/");
	expect(devWebUrl("5179")).toBe("http://localhost:5179/");
	expect(() => devWebUrl("0")).toThrow(/端口/);
	expect(webDistDir({ packaged: true, resourcesPath: "/Resources", moduleDir: "/app/out/main" })).toBe(
		join("/Resources", "web"),
	);
	expect(webDistDir({ packaged: false, resourcesPath: "/Resources", moduleDir: "/repo/apps/desktop/out/main" })).toBe(
		join("/repo/apps/web/dist"),
	);
});
