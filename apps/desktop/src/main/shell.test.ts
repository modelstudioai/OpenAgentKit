import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import {
	createNavigationPolicy,
	decidePreviewNavigation,
	decideWindowOpen,
	isReturnShortcut,
	returnToAppScript,
	shouldOfferAppReturn,
	windowBackground,
	windowSurface,
} from "./navigation.ts";
import { DESKTOP_PAGE_PORT, desktopPageUrl, devWebUrl, webDistDir } from "./paths.ts";
import { DesktopPagePortBusyError, desktopFailureQuery, resolveStaticFile, startStaticServer } from "./web-server.ts";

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

	test("安装包绑定固定回环端口，端口被占用时说明企业登录需要它", async () => {
		expect(desktopPageUrl()).toBe("http://127.0.0.1:47321/");
		expect(DESKTOP_PAGE_PORT).toBe(47321);
		const server = await startStaticServer(root, DESKTOP_PAGE_PORT);
		try {
			expect(server.url).toBe(desktopPageUrl());
			const page = await fetch(server.url);
			expect(await page.text()).toBe("<p>chat</p>");
			const busy = await startStaticServer(root, DESKTOP_PAGE_PORT).then(
				() => null,
				(error: unknown) => error,
			);
			expect(busy).toBeInstanceOf(DesktopPagePortBusyError);
			expect(desktopFailureQuery(busy)).toEqual({ reason: "port", port: "47321" });
			expect(desktopFailureQuery(new Error("其他"))).toEqual({ reason: "server" });
		} finally {
			await server.close();
		}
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

test("企业登录留在原窗口，回跳后普通网页仍交给系统浏览器", () => {
	const appOrigin = "http://127.0.0.1:43123";
	const policy = createNavigationPolicy(() => appOrigin);
	const auth = new URL("http://127.0.0.1:8180/realms/kit/protocol/openid-connect/auth");
	auth.searchParams.set("redirect_uri", `${appOrigin}/`);
	auth.searchParams.set("code_challenge", "abc");
	expect(policy.main(`${appOrigin}/`, auth.href)).toBe("allow");
	expect(policy.main(auth.href, "https://idp.example.test/oauth/authorize")).toBe("allow");
	expect(policy.main("https://idp.example.test/oauth/authorize", `${appOrigin}/#code=1&state=2`)).toBe("allow");
	expect(policy.main(`${appOrigin}/`, "https://example.test/docs")).toBe("external");
	expect(policy.main(`${appOrigin}/`, "file:///etc/passwd")).toBe("deny");
	expect(policy.main(`${appOrigin}/`, "javascript:alert(1)")).toBe("deny");
});

test("离开体验页后可以整页返回，返回后外链不再留在窗口里", () => {
	const appOrigin = "http://localhost:5173";
	const policy = createNavigationPolicy(() => appOrigin);
	const auth = new URL("http://127.0.0.1:8180/realms/kit/protocol/openid-connect/auth");
	auth.searchParams.set("redirect_uri", `${appOrigin}/`);
	expect(policy.main(`${appOrigin}/`, auth.href)).toBe("allow");
	expect(shouldOfferAppReturn(appOrigin, auth.href)).toBe(true);
	expect(shouldOfferAppReturn(appOrigin, `${appOrigin}/`)).toBe(false);
	expect(shouldOfferAppReturn("", auth.href)).toBe(false);
	policy.reset();
	expect(policy.main(`${appOrigin}/`, "https://example.test/docs")).toBe("external");
	expect(isReturnShortcut({ type: "keyDown", key: "ArrowLeft", meta: true })).toBe(true);
	expect(isReturnShortcut({ type: "keyDown", key: "ArrowLeft", alt: true })).toBe(true);
	expect(isReturnShortcut({ type: "keyDown", key: "ArrowLeft" })).toBe(false);
	expect(isReturnShortcut({ type: "keyDown", key: "BrowserBack" })).toBe(true);
	const script = returnToAppScript(`${appOrigin}/`);
	expect(script).toContain("返回");
	expect(script).toContain(JSON.stringify(`${appOrigin}/`));
	expect(script).toContain("#171717");
	expect(script).toContain("#2b2b2b");
	expect(script).toContain("border-radius: 10px");
	expect(script).not.toContain("#f4f4f5");
	expect(script).not.toContain("file://");
	expect(windowSurface(appOrigin, auth.href)).toBe("foreign");
	expect(windowSurface(appOrigin, `${appOrigin}/`)).toBe("app");
	expect(windowBackground("app", false)).toBe("#ffffff");
	expect(windowBackground("app", true)).toBe("#1a1a1a");
	expect(windowBackground("foreign", false)).toBe("#1a1a1a");
});

test("HTTP 302 回到体验页后，外链重新交给系统浏览器", () => {
	const appOrigin = "http://127.0.0.1:47321";
	const policy = createNavigationPolicy(() => appOrigin);
	const auth = new URL("http://127.0.0.1:8180/realms/kit/protocol/openid-connect/auth");
	auth.searchParams.set("redirect_uri", `${appOrigin}/`);
	expect(policy.main(`${appOrigin}/`, auth.href)).toBe("allow");
	policy.landed("https://idp.example.test/oauth/authorize");
	expect(policy.main("https://idp.example.test/oauth/authorize", "https://example.test/continue")).toBe("allow");
	policy.landed(`${appOrigin}/#code=1&state=2`);
	expect(policy.main(`${appOrigin}/`, "https://example.test/docs")).toBe("external");
});

test("别的回跳地址不能借企业登录留在窗口里", () => {
	const policy = createNavigationPolicy(() => "http://localhost:5173");
	const auth = new URL("http://127.0.0.1:8180/realms/kit/protocol/openid-connect/auth");
	auth.searchParams.set("redirect_uri", "https://evil.example/callback");
	expect(policy.main("http://localhost:5173/", auth.href)).toBe("external");
});

test("文件预览打开沙箱窗口，网页外链和其他协议分开处理", () => {
	expect(decideWindowOpen("about:blank")).toBe("preview");
	expect(decideWindowOpen("https://example.test/guide")).toBe("external");
	expect(decideWindowOpen("http://127.0.0.1:8787/healthz")).toBe("external");
	expect(decideWindowOpen("file:///tmp/secret.pdf")).toBe("deny");
	expect(decideWindowOpen("openagentkit://callback")).toBe("deny");
	expect(decideWindowOpen("https://user:secret@example.test/")).toBe("deny");
	expect(decidePreviewNavigation("about:blank")).toBe("allow");
	expect(decidePreviewNavigation("blob:http://127.0.0.1:43123/8b6c")).toBe("allow");
	expect(decidePreviewNavigation("https://example.test/")).toBe("deny");
	expect(decidePreviewNavigation("file:///tmp/secret.pdf")).toBe("deny");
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
