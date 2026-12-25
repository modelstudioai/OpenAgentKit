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
let exchanges = 0;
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
		exchanges++;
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
			KIT_SESSION_COOKIE_NAME: "fixture_staff",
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
			const headersFor = (id) => ({
				origin: base,
				"x-kit-session": "cookie",
				"x-kit-protocol-version": "3.0.0",
				...(id && { "x-kit-session-id": id }),
			});
			const credentials = { username: "fixturelocal", password: "Aa1!" + randomUUID().slice(0, 16) };
			let employee;
			const local = await browser.newContext();
			const builtin = await browser.newContext();
			const me = base + "/api/kit/auth/me";
			const read = async (ctx) => ctx.request.get(me, { headers: headersFor() });

			for (const target of extension ? ["web", "web-vue", "console"] : ["web"]) {
				for (const negative of extension ? [false, "path", "issuer", "duplicate"] : [false]) {
					const page = await browser.newPage();
					if (target !== "web" || negative)
						await page.route(base + "/**", (route) => {
							const path = new URL(route.request().url()).pathname;
							if (path.startsWith("/api/")) return route.continue();
							return route.fulfill({
								path: join(
									root,
									"apps",
									target,
									"dist",
									path === "/" || path === "/admin/" || path === "/wrong" ? "index.html" : path,
								),
							});
						});
					page.setDefaultTimeout(12000);
					await page.goto(base);
					if (!automatic || target === "console") await page.getByRole("button", { name: loginName }).click();
					await page.getByText("Continue").click();
					if (negative) {
						const endpoint = target === "console" ? "/api/admin/identity" : "/api/kit/auth/me";
						const callback = new URL(await page.getByText("Confirm").getAttribute("href"));
						if (negative !== "path") {
							const params = new URLSearchParams(callback.hash.slice(1));
							if (negative === "issuer") params.set("iss", "https://other.example.test");
							else params.append("iss", issuer);
							callback.hash = params.toString();
						} else callback.pathname = "/wrong";
						const before = exchanges;
						let complete = 0;
						page.on("request", (r) => {
							if (r.url().endsWith("/oidc/complete")) complete++;
						});
						await page.goto(callback.href);
						await page.waitForLoadState("networkidle");
						const status = (
							await page.request.get(base + endpoint, {
								headers: { "x-kit-session": "cookie", "x-kit-protocol-version": "3.0.0" },
							})
						).status();
						process.stdout.write(
							`${target} ${negative} 异常回调 complete=${complete} token=${exchanges - before} identity=${status}\n`,
						);
						assert.deepEqual([complete, exchanges - before, status], [0, 0, 401]);
						await page.close();
						continue;
					}
					const restored = page.waitForResponse(
						(r) =>
							r.url().endsWith(target === "console" ? "/api/admin/identity" : "/api/kit/auth/me") && r.status() === 200,
					);
					if (extension && target !== "web") {
						const callback = new URL(await page.getByText("Confirm").getAttribute("href"));
						const params = new URLSearchParams(callback.hash.slice(1));
						params.delete("iss");
						callback.hash = params.toString();
						await page.goto(callback.href);
					} else await page.getByText("Confirm").click();
					const identity = await restored;
					if (extension && target === "web") {
						const { data } = await identity.json();
						const updated = await page.request.post(base + "/api/kit/auth/password", {
							headers: headersFor(data.session_id),
							data: { action: "set", ...credentials, confirm_password: credentials.password },
						});
						assert.equal(updated.status(), 200, "set password");
						const login = await local.request.post(base + "/api/kit/auth/login", {
							headers: headersFor(),
							data: credentials,
						});
						assert.equal(login.status(), 200);
						const member = (await login.json()).data.member;
						assert.equal(member.oidc_bound, true);
						assert.deepEqual(
							member.oidc_sources.map((s) => s.id),
							["example"],
						);
					}
					if (extension && target === "web-vue")
						employee = await browser.newContext({ storageState: await page.context().storageState() });
					if (extension && target === "console") {
						const { data } = await identity.json();
						const headers = {
							"x-kit-session": "cookie",
							"x-kit-session-id": data.session_id,
							"x-kit-protocol-version": "3.0.0",
						};
						const members = await page.request.get(base + "/api/admin/members", { headers });
						const rows = (await members.json()).data;
						const row = rows[0];
						const binding = await page.request.get(base + "/api/admin/members/" + row.member_id + "/oidc-binding", {
							headers: { ...headers, "x-kit-auth-source": "example" },
						});
						const bound = (await binding.json()).data?.issuer === issuer;
						process.stdout.write(`成员列表=${row.oidc_bound} 扩展明细=${bound}\n`);
						assert.ok(row.oidc_bound && bound);
						assert.deepEqual(
							row.oidc_sources.map((s) => s.id),
							["example"],
						);
						const endpoint = base + "/api/admin/members/" + row.member_id + "/oidc-binding";
						const legacy = headersFor(data.session_id);
						assert.equal((await page.request.delete(endpoint, { headers: legacy })).status(), 204);
						assert.equal((await read(employee)).status(), 200);
						assert.ok((await page.request.put(endpoint, { headers: legacy, data: { sub: "one" } })).ok());
						const sources = async () => (await (await read(local)).json()).data.member.oidc_sources.map((s) => s.id);
						assert.deepEqual(await sources(), ["keycloak", "example"]);
						// 令牌签发时间以秒计，必须晚于绑定的毫秒时间戳。
						await new Promise((resolve) => setTimeout(resolve, 1100));
						const token = await new SignJWT({ azp: "desktop", typ: "Bearer" })
							.setIssuer(new URL("/realms/builtin", issuer).href)
							.setSubject("one")
							.setIssuedAt()
							.setExpirationTime("5m")
							.setAudience("server")
							.setJti(randomUUID())
							.setProtectedHeader({ alg: "RS256", kid: key.kid })
							.sign(privateKey);
						const result = await builtin.request.post(base + "/api/kit/auth/oidc/exchange", {
							headers: { ...headersFor(), authorization: "Bearer " + token },
						});
						assert.equal(result.status(), 200, "builtin exchange");
						assert.equal(
							(
								await page.request.delete(endpoint, { headers: { ...legacy, "x-kit-auth-source": "example" } })
							).status(),
							204,
						);
						assert.equal((await read(employee)).status(), 401);
						assert.equal((await read(builtin)).status(), 200);
						assert.deepEqual(await sources(), ["keycloak"]);
						assert.equal((await page.request.get(base + "/api/admin/identity", { headers })).status(), 200);
						assert.equal((await page.request.delete(endpoint, { headers: legacy })).status(), 204);
						assert.deepEqual(await sources(), []);
						assert.equal((await read(builtin)).status(), 401);
						assert.equal(
							(await (await page.request.get(base + "/api/admin/members", { headers })).json()).data[0].oidc_bound,
							false,
						);
						process.stdout.write("按源解绑与密码、管理角色隔离通过\n");
					}
					if (target === "web") await expect(page.getByTestId("sidebar-user-trigger")).toBeVisible({ timeout: 12000 });
					process.stdout.write(`通过 ${target} 登录及回读\n`);
					await page.close();
				}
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
