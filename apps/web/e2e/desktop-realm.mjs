/** 本地验收专用的隔离 Realm，未配置真实客户身份源。 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

async function reservePort() {
	const listener = createServer();
	listener.listen(0, "127.0.0.1");
	await once(listener, "listening");
	const port = listener.address().port;
	await new Promise((resolve) => listener.close(resolve));
	return port;
}

export async function startRealm(dir, mode, consoleBase) {
	if (!["public", "confidential", "par"].includes(mode)) throw new Error("选择 public、confidential 或 par");
	const home = process.env.KIT_KEYCLOAK_HOME;
	if (!home) throw new Error("需要 KIT_KEYCLOAK_HOME 指向解压的 Keycloak 测试发行包");
	const kc = join(dir, "keycloak");
	await cp(home, kc, { recursive: true, filter: (path) => path !== join(home, "data") });
	const imports = join(kc, "data/import");
	await mkdir(imports, { recursive: true, mode: 0o700 });
	const port = await reservePort(),
		kitPort = await reservePort();
	const base = `http://localhost:${kitPort}`,
		issuer = `http://127.0.0.1:${port}/realms/desktop`;
	const clientId = "desktop-web",
		secret = randomUUID(),
		username = "tester",
		password = randomUUID();
	const confidential = mode !== "public";
	const client = {
		clientId,
		protocol: "openid-connect",
		enabled: true,
		publicClient: !confidential,
		...(confidential ? { secret } : {}),
		standardFlowEnabled: true,
		implicitFlowEnabled: false,
		directAccessGrantsEnabled: false,
		redirectUris: [base, consoleBase].filter(Boolean).map((origin) => `${origin}/`),
		webOrigins: [base, consoleBase].filter(Boolean),
		attributes: { "pkce.code.challenge.method": "S256" },
		protocolMappers: [
			{
				name: "kit-api",
				protocol: "openid-connect",
				protocolMapper: "oidc-audience-mapper",
				config: { "included.custom.audience": "kit-api", "access.token.claim": "true", "id.token.claim": "false" },
			},
		],
	};
	await writeFile(
		join(imports, "desktop-realm.json"),
		JSON.stringify({
			realm: "desktop",
			enabled: true,
			sslRequired: "external",
			clients: [client],
			users: [
				{
					username,
					firstName: "Kit",
					lastName: "Tester",
					email: "tester@example.test",
					emailVerified: true,
					enabled: true,
					credentials: [{ type: "password", value: password, temporary: false }],
				},
			],
		}),
		{ mode: 0o600 },
	);
	const child = spawn(
		join(kc, "bin/kc.sh"),
		["start-dev", "--http-host=127.0.0.1", `--http-port=${port}`, "--import-realm"],
		{
			env: {
				PATH: process.env.PATH,
				HOME: dir,
				JAVA_HOME: process.env.KIT_KEYCLOAK_JAVA_HOME || process.env.JAVA_HOME,
			},
			stdio: "ignore",
		},
	);
	async function stop() {
		if (child.exitCode !== null || child.signalCode !== null) return;
		const done = once(child, "exit");
		child.kill("SIGTERM");
		await done;
	}
	try {
		const timeout = Date.now() + 90000;
		for (;;) {
			if (child.exitCode !== null || Date.now() > timeout) throw new Error("本地 Keycloak 启动失败");
			if (
				await fetch(`${issuer}/.well-known/openid-configuration`)
					.then(async (r) => (await r.json()).issuer === issuer)
					.catch(() => false)
			)
				break;
			await sleep(300);
		}
		return {
			username,
			password,
			stop,
			mode,
			env: {
				PORT: String(kitPort),
				KIT_CORS_ORIGINS: client.webOrigins.join(","),
				...(consoleBase ? { KIT_OIDC_ADMIN_REDIRECT_URI: `${consoleBase}/` } : {}),
				KIT_SSO_ENABLED: "true",
				KIT_OIDC_ISSUER: issuer,
				KIT_OIDC_CLIENT_ID: clientId,
				KIT_OIDC_AUDIENCE: "kit-api",
				...(confidential
					? {
							KIT_OIDC_CLIENT_TYPE: "confidential",
							KIT_OIDC_CLIENT_SECRET: secret,
							KIT_OIDC_REDIRECT_URIS: `${base}/`,
							KIT_OIDC_PAR_ENABLED: String(mode === "par"),
						}
					: {}),
			},
		};
	} catch (e) {
		await stop();
		throw e;
	}
}
