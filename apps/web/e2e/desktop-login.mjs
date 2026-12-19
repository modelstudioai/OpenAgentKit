/** 隔离 Electron、真实本地 Server 和模拟 Realm。仅监听回环，不依赖外部账号。 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { _electron, chromium, expect } from "@playwright/test";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const desktop = join(root, "apps/desktop");
const electron = createRequire(join(desktop, "package.json"))("electron");
const { exportJWK, generateKeyPair, SignJWT } = createRequire(join(root, "apps/server/package.json"))("jose");
const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
const key = { ...(await exportJWK(publicKey)), kid: "mock", alg: "RS256" };
async function listen(server) {
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return server.address().port;
}
const reservation = createServer();
const port = await listen(reservation);
const base = `http://localhost:${port}`;
const codes = new Map(),
	pushed = new Map(),
	starts = [];
const realm = createServer((req, res) =>
	respond(req, res).catch(() => {
		res.writeHead(400);
		res.end();
	}),
);
const extension = process.argv[2] === "extension";
const automatic = extension && process.argv.includes("--automatic");
const loginName = extension ? "Example Login" : /企业登录|Enterprise SSO/;
const mfa = createServer((req, res) => {
	const target = new URL(req.url, base).searchParams.get("return");
	if (!target?.startsWith(base + "/#") && !target?.startsWith(base + "/admin/#")) return res.end();
	res.setHeader("Content-Type", "text/html");
	res.end(`<a href="${target}">Confirm</a>`);
});
const challenge = `http://127.0.0.1:${await listen(mfa)}/`;
const issuer = `http://127.0.0.1:${await listen(realm)}${extension ? "/identity" : "/realms/demo"}`;
const path = issuer + "/protocol/openid-connect";
const secret = randomUUID();
async function respond(req, res) {
	const url = new URL(req.url, issuer);
	res.setHeader("Access-Control-Allow-Origin", base);
	res.setHeader("Access-Control-Allow-Credentials", "true");
	function json(value) {
		res.setHeader("Content-Type", "application/json");
		res.end(JSON.stringify(value));
	}
	if (url.href.endsWith("/certs")) return json({ keys: [key] });
	if (url.href.endsWith("/openid-configuration"))
		return json({ issuer, pushed_authorization_request_endpoint: path + "/par" });
	let raw = "";
	for await (const chunk of req) raw += chunk;
	const body = new URLSearchParams(raw);
	if (url.pathname.endsWith("/par")) {
		assert.equal(req.headers.authorization, "Basic " + Buffer.from("desktop:" + secret).toString("base64"));
		const ref = "urn:ietf:params:oauth:request_uri:" + randomUUID();
		pushed.set(ref, body);
		return json({ request_uri: ref, expires_in: 60 });
	}
	if (url.pathname.endsWith("/auth")) {
		const id = url.searchParams.get("client_id");
		const params = par ? pushed.get(url.searchParams.get("request_uri")) : url.searchParams;
		assert.equal(params.get("client_id"), id);
		assert.ok([base + "/", base + "/admin/"].includes(params.get("redirect_uri")));
		assert.equal(params.get("code_challenge_method"), "S256");
		assert.ok(params.get("nonce"));
		const code = randomUUID();
		codes.set(code, params);
		starts.push(id);
		const callback =
			params.get("redirect_uri") + "#" + new URLSearchParams({ state: params.get("state"), code, iss: issuer });
		res.setHeader("Content-Type", "text/html");
		return res.end(`<a href="${challenge}?return=${encodeURIComponent(callback)}">Continue</a>`);
	}
	if (url.pathname.endsWith("/token")) {
		const params = codes.get(body.get("code"));
		codes.delete(body.get("code"));
		assert.equal(body.get("redirect_uri"), params.get("redirect_uri"));
		assert.equal(
			createHash("sha256").update(body.get("code_verifier")).digest("base64url"),
			params.get("code_challenge"),
		);
		const id = params.get("client_id");
		const sign = (aud, typ) =>
			new SignJWT({
				groups: ["/staff", "/owners"],
				nonce: params.get("nonce"),
				azp: id,
				typ,
				preferred_username: "fixture",
				sid: "fixture",
			})
				.setIssuer(issuer)
				.setSubject("one")
				.setIssuedAt()
				.setExpirationTime("5m")
				.setAudience(aud)
				.setJti(randomUUID())
				.setProtectedHeader({ alg: "RS256", kid: key.kid })
				.sign(privateKey);
		return json({
			access_token: await sign("server", "Bearer"),
			id_token: await sign(id, "ID"),
			token_type: "Bearer",
			expires_in: 300,
		});
	}
	return json({ sub: "one" });
}
const dir = await mkdtemp(join(tmpdir(), "desktop-login-"));
const par = process.argv[2] === "par";
const provider = { issuer, clientId: "desktop" };
reservation.close();
const server = spawn(
	process.execPath,
	extension ? ["--import", "tsx", "tests/fixtures/extension-login.ts"] : ["apps/server/dist/bin.js"],
	{
		cwd: extension ? join(root, "apps/server") : root,
		env: {
			PATH: process.env.PATH,
			HOME: dir,
			KIT_ENV_FILE: "off",
			KIT_GATEWAY: "mock",
			KIT_AGENT_ACCESS_MODE: "prepare",
			KIT_DATA_DIR: join(dir, "store"),
			KIT_WEB_ROOT: join(root, "apps/web/dist"),
			PORT: String(port),
			KIT_OIDC_ISSUER: extension ? new URL("/realms/builtin", issuer).href : issuer,
			...(extension ? { TEST_ISSUER: issuer, TEST_SECRET: secret, TEST_AUTOMATIC: String(automatic) } : {}),
			KIT_OIDC_CLIENT_ID: provider.clientId,
			KIT_OIDC_AUDIENCE: "server",
			...(par
				? {
						KIT_OIDC_CLIENT_TYPE: "confidential",
						KIT_OIDC_CLIENT_SECRET: secret,
						KIT_OIDC_PAR_ENABLED: "true",
						KIT_OIDC_REDIRECT_URIS: base + "/",
					}
				: {}),
			KIT_MACHINE_TOKENS: "fixture:" + randomUUID(),
		},
	},
);
let app;
try {
	await expect
		.poll(
			async () =>
				fetch(base + "/api/config").then(
					(r) => r.status,
					() => 0,
				),
			{ timeout: 15000 },
		)
		.toBe(200);
	const launch = () =>
		_electron.launch({
			executablePath: electron,
			args: [`--user-data-dir=${dir}/profile`, desktop],
			env: {
				PATH: process.env.PATH,
				HOME: dir,
				KIT_WEB_DEV_PORT: String(port),
				ELECTRON_RENDERER_URL: pathToFileURL(join(desktop, "out/renderer/index.html")).href,
			},
			timeout: 20000,
		});
	app = await launch();
	let main = await app.firstWindow();
	const enterprise = () => main.getByRole("button", { name: loginName });
	async function authView() {
		const find = () =>
			app
				.context()
				.pages()
				.find((p) => p.url().startsWith(issuer));
		await expect.poll(() => !!find(), { timeout: 12000 }).toBe(true);
		const page = find();
		assert.equal(await page.evaluate(() => typeof window.kitDesktop), "undefined");
		assert.equal(new URL(main.url()).origin, base);
		return page;
	}
	if (!automatic) await enterprise().click();
	await authView();
	assert.deepEqual(starts, ["desktop"]);
	assert.equal(
		await main.evaluate(
			async (p) =>
				window.kitDesktop.openLogin(p).then(
					() => false,
					() => true,
				),
			provider,
		),
		true,
	);
	const close = app
		.context()
		.pages()
		.find((p) => p.url().startsWith("data:text/html"));
	await close.getByRole("button").click();
	await expect(enterprise()).toBeEnabled();
	await expect.poll(() => app.context().pages().length).toBe(1);
	assert.equal(
		await main.evaluate(
			async (p) =>
				window.kitDesktop.openLogin(p).then(
					() => false,
					() => true,
				),
			{ ...provider, clientId: "other" },
		),
		true,
	);
	await app.evaluate(() => {
		const original = globalThis.setTimeout;
		globalThis.setTimeout = (callback, delay, ...args) => {
			if (delay !== 600000) return original(callback, delay, ...args);
			globalThis.setTimeout = original;
			return original(callback, 1800, ...args);
		};
	});
	await enterprise().click();
	const expired = await authView();
	await expect(enterprise()).toBeEnabled();
	await expect.poll(() => expired.isClosed()).toBe(true);
	await enterprise().click();
	const auth = await authView();
	await auth.getByText("Continue").click();
	await auth.waitForURL(challenge + "**");
	assert.equal(await auth.evaluate(() => typeof window.kitDesktop), "undefined");
	await auth.getByText("Confirm").click();
	const enter = main.getByRole("button", { name: /直接进入|Continue directly/ });
	await expect(enter).toBeVisible({ timeout: 12000 });
	await enter.click();
	const user = () => main.getByTestId("sidebar-user-trigger");
	await expect(user()).toBeVisible({ timeout: 12000 });
	await main.reload();
	await expect(user()).toBeVisible({ timeout: 12000 });
	assert.deepEqual(starts, ["desktop", "desktop", "desktop"]);
	await app.close();
	app = await launch();
	main = await app.firstWindow();
	await expect(user()).toBeVisible({ timeout: 12000 });
	await user().hover();
	await main.getByRole("menuitem", { name: /退出登录|Sign out/ }).click();
	await expect(enterprise()).toBeEnabled();
	await main.reload();
	await expect(enterprise()).toBeEnabled();
	assert.deepEqual(starts, ["desktop", "desktop", "desktop"]);
	assert.equal(app.windows().length, 1);
	if (process.argv.includes("--browser")) {
		const browser = await chromium.launch({ channel: "chrome", headless: true });
		try {
			for (const target of extension ? ["web", "web-vue", "console"] : ["web"]) {
				const page = await browser.newPage();
				if (target !== "web")
					await page.route(base + "/**", (route) => {
						const path = new URL(route.request().url()).pathname;
						if (path.startsWith("/api/")) return route.continue();
						return route.fulfill({
							path: join(root, "apps", target, "dist", path === "/" || path === "/admin/" ? "index.html" : path),
						});
					});
				page.setDefaultTimeout(12000);
				await page.goto(base);
				if (!automatic || target === "console") await page.getByRole("button", { name: loginName }).click();
				await page.getByText("Continue").click();
				const restored = page.waitForResponse(
					(r) =>
						r.url().endsWith(target === "console" ? "/api/admin/identity" : "/api/kit/auth/me") && r.status() === 200,
				);
				await page.getByText("Confirm").click();
				await restored;
				if (target === "web") await expect(page.getByTestId("sidebar-user-trigger")).toBeVisible({ timeout: 12000 });
				process.stdout.write(`通过 ${target} 登录及回读\n`);
				await page.close();
			}
		} finally {
			await browser.close();
		}
	}
	process.stdout.write(
		`通过 登录、MFA、取消重试、首次入驻与退出 ${extension ? "Extension" : par ? "PAR" : "Public"}\n`,
	);
} finally {
	await app?.close();
	server.kill();
	realm.close();
	mfa.close();
	await rm(dir, { recursive: true, force: true });
}
