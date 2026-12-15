import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createWebSite } from "../src/http/web-site.ts";
import { openDatabase } from "../src/store/db.ts";
import { testConfig } from "./helpers/config.ts";
import { createTestApp } from "./helpers/http.ts";
import { createKitServices } from "./helpers/services.ts";

const directories: string[] = [];
afterEach(async () => {
	for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});

async function fixture(host: boolean) {
	const dir = await mkdtemp(join(tmpdir(), "kit-site-"));
	directories.push(dir);
	const root = join(dir, ".deployment", "web");
	await mkdir(join(root, "assets"), { recursive: true });
	await writeFile(join(root, "index.html"), "<main>v1</main>");
	await writeFile(join(root, "assets", "entry-12345678.js"), "export {}");
	await writeFile(join(dir, "private.js"), "private");
	await writeFile(join(root, "assets", ".private.js"), "private");
	if (process.platform !== "win32") await symlink(join(dir, "private.js"), join(root, "assets", "linked.js"));
	const config = testConfig({ KIT_GATEWAY: "mock", KIT_DATA_DIR: dir, KIT_WEB_ROOT: host ? root : undefined });
	return { root, app: createTestApp(createKitServices(config, await openDatabase(dir))) };
}

const headers = { accept: "text/html,application/xhtml+xml" };

function navigate(url: URL) {
	return new Promise<{ html: string; headers: import("node:http").IncomingHttpHeaders }>((resolve, reject) => {
		get(url, { headers: { ...headers, "sec-fetch-mode": "navigate" } }, (res) => {
			let html = "";
			res.setEncoding("utf8");
			res.on("data", (s) => {
				html += s;
			});
			res.on("end", () => resolve({ html, headers: res.headers }));
			res.on("error", reject);
		}).on("error", reject);
	});
}

it("托管员工站点时可刷新深链、切换 HTML 和回退，不改变原有 API 合同", async () => {
	const { app, root } = await fixture(true);
	const url = (await app.request("/healthz")).url;
	for (const version of ["v1", "v2", "v1"]) {
		await writeFile(join(root, "index.html"), `<main>${version}</main>`);
		const doc = await navigate(new URL("/chat/agent/session?code=example", url));
		expect(doc.html).toBe(`<main>${version}</main>`);
		expect(doc.headers["cache-control"]).toContain("no-store");
		expect(doc.headers["referrer-policy"]).toBe("no-referrer");
		const asset = await app.request("/assets/entry-12345678.js", { method: "HEAD" });
		expect(asset.headers.get("content-type")).toContain("javascript");
		expect(asset.headers.get("cache-control")).toContain("immutable");
	}
	for (const path of ["/healthz", "/api/config", "/openapi.json"]) {
		const response = await app.request(path, { headers });
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("application/json");
	}
	expect((await app.request("/api/kit/files/missing.js", { headers })).status).toBe(401);
	for (const path of [
		"/api/missing",
		"/assets/no-file",
		"/assets/linked.js",
		"/assets/.private.js",
		"/assets/missing.js",
		"/assets/%2e%2e%2fprivate.js",
		"/brand/missing.png",
		"/.env",
		"/%xx",
		"/missing.map",
	])
		expect((await app.request(path, { headers })).status, path).toBe(404);
	expect((await app.request("/chat/test")).status).toBe(404);
	expect((await app.request("/chat/test", { headers, method: "POST" })).status).toBe(404);
});

it("默认保留 API 独立部署，显式启用时拒绝无入口目录", async () => {
	const { app, root } = await fixture(false);
	expect((await app.request("/", { headers })).status).toBe(404);
	await expect(createWebSite(join(root, "assets"))).rejects.toThrow("KIT_WEB_ROOT");
});
