import { validOidcFragment } from "@openagentkit/sdk/auth";
import {
	type AdminAuthConfig,
	AdminCookieSessionViewSchema,
	KitError,
	type LoginCapabilities,
	type LoginSource,
	type OidcClientConfig,
	OidcCompleteRequestSchema,
	OidcStartViewSchema,
} from "@openagentkit/sdk/protocol";
import i18n from "i18next";
import { adminBaseUrl } from "./auth.ts";
import { adminRequest, setAdminSession } from "./kit.ts";

const pendingKey = "kit.console.oidc";
const authPath = "/api/admin/auth";
interface PendingLogin {
	source?: string;
	client?: string;
	state: string;
	redirectUri: string;
	baseUrl: string;
	returnUrl: string;
	publicClient?: boolean;
	expiresAt?: number;
}
type Callback = { pending: PendingLogin; code: string | null; fragment: string } | { invalid: true };

function readPendingLogin(): PendingLogin | undefined {
	try {
		const pending: Partial<PendingLogin> | null = JSON.parse(sessionStorage.getItem(pendingKey) ?? "null");
		if (
			pending &&
			typeof pending.state === "string" &&
			typeof pending.redirectUri === "string" &&
			typeof pending.baseUrl === "string" &&
			typeof pending.returnUrl === "string"
		) {
			return {
				source: pending.source,
				client: pending.client,
				state: pending.state,
				redirectUri: pending.redirectUri,
				baseUrl: pending.baseUrl,
				returnUrl: pending.returnUrl,
				publicClient: pending.publicClient,
				expiresAt: pending.expiresAt,
			};
		}
	} catch {
		// 失去当前标签页的登录交易后，需要从登录页重新发起。
	}
}

/** 清除授权码，回到发起登录的管理页面及后端地址，再读取公开配置。 */
export function takeAdminOidcCallback(): Callback | undefined {
	const current = new URL(window.location.href);
	const fragment = current.hash;
	const params = new URLSearchParams(fragment.slice(1));
	if (!params.has("state") || (!params.has("code") && !params.has("error"))) return undefined;
	current.hash = "";
	window.history.replaceState(window.history.state, "", current);
	const pending = readPendingLogin();
	if (!pending || pending.state !== params.get("state") || pending.redirectUri !== current.href)
		return { invalid: true };
	sessionStorage.removeItem(pendingKey);
	const returnUrl = URL.parse(pending.returnUrl);
	if (!returnUrl || returnUrl.origin !== current.origin) return { invalid: true };
	window.history.replaceState(window.history.state, "", returnUrl);
	return { pending, fragment, code: params.has("error") ? null : params.get("code") };
}

function selection(id?: string): Record<string, string> {
	return id ? { "x-kit-auth-source": id } : {};
}
function post(path: string, data: object, id?: string) {
	return adminRequest().json<{ data: unknown }>(`${authPath}${path}`, {
		method: "POST",
		headers: { ...selection(id), "content-type": "application/json" },
		body: JSON.stringify(data),
	});
}

async function publicClient(config: OidcClientConfig, redirectUri: string) {
	const issuer = new URL(config.issuer);
	const match = issuer.pathname.match(/^(.*)\/realms\/([A-Za-z0-9._-]+)$/);
	if (!match) throw new Error(i18n.t("auth:oidcFailed"));
	const { default: Keycloak } = await import("keycloak-js");
	const client = new Keycloak({ url: issuer.origin + match[1], realm: match[2]!, clientId: config.clientId });
	await client.init({
		flow: "standard",
		pkceMethod: "S256",
		responseMode: "fragment",
		checkLoginIframe: false,
		redirectUri,
	});
	return client;
}

function fingerprint(source: LoginSource) {
	return JSON.stringify([source.issuer, source.clientId, source.clientType, source.authorizationEndpoint]);
}
function checkRedirect(source: LoginSource, flow: { authorization_url: string; state?: string }) {
	const url = new URL(flow.authorization_url);
	const params = new URLSearchParams(url.search);
	url.search = "";
	if (
		url.href !== source.authorizationEndpoint ||
		params.get("client_id") !== source.clientId ||
		params.get("redirect_uri") !== source.redirectUri ||
		params.get("state") !== flow.state ||
		params.get("code_challenge_method") !== "S256" ||
		!params.get("nonce")
	)
		throw new Error(i18n.t("auth:oidcFailed"));
}
export function startAdminSource(source: LoginSource) {
	if (!source.redirectUri) throw new Error(i18n.t("auth:oidcFailed"));
	return startAdminOidc({ mode: "oidc", redirectUri: source.redirectUri }, source, source);
}
function autoKey() {
	return `${pendingKey}.automatic:${adminBaseUrl()}`;
}
export async function startAdminOidc(config: AdminAuthConfig, oidc?: OidcClientConfig, source?: LoginSource) {
	const chosen = source ? { source: source.id, client: fingerprint(source) } : {};
	if (source) sessionStorage.setItem(autoKey(), "1");
	if (new URL(config.redirectUri).origin !== window.location.origin)
		throw new Error(i18n.t("auth:oidcRedirectMismatch"));
	if (oidc && oidc.clientType !== "confidential") {
		const client = await publicClient(oidc, config.redirectUri);
		const url = new URL(await client.createLoginUrl({ redirectUri: config.redirectUri, prompt: "login" }));
		const state = url.searchParams.get("state");
		if (!state || url.searchParams.get("code_challenge_method") !== "S256") throw new Error(i18n.t("auth:oidcFailed"));
		sessionStorage.setItem(
			pendingKey,
			JSON.stringify({
				...chosen,
				state,
				baseUrl: adminBaseUrl(),
				redirectUri: config.redirectUri,
				returnUrl: window.location.href,
				publicClient: true,
				expiresAt: Date.now() + 600000,
			}),
		);
		window.location.assign(url.href);
		return;
	}
	const { data } = await post("/oidc/start", { redirect_uri: config.redirectUri }, source?.id);
	const started = OidcStartViewSchema.parse(data);
	if (source?.authorizationEndpoint) checkRedirect(source, started);
	if (!started.state) throw new Error(i18n.t("auth:oidcFailed"));
	const pending: PendingLogin = {
		...chosen,
		state: started.state,
		baseUrl: adminBaseUrl(),
		redirectUri: config.redirectUri,
		returnUrl: window.location.href,
	};
	sessionStorage.setItem(pendingKey, JSON.stringify(pending));
	window.location.assign(started.authorization_url);
}

async function acceptCookie(data: unknown) {
	const issued = AdminCookieSessionViewSchema.parse(data);
	const result = await adminRequest().json<{ data: unknown }>("/api/admin/identity", {
		headers: { "x-kit-session-id": issued.session_id },
	});
	const current = AdminCookieSessionViewSchema.parse(result.data);
	if (current.subject !== issued.subject || current.session_id !== issued.session_id)
		throw new Error(i18n.t("auth:sessionMismatch"));
	setAdminSession(current);
}

export async function loginAdminPassword(username: string, password: string) {
	const { data } = await post("/login", { username, password });
	await acceptCookie(data);
}

async function finishPublic(callback: Extract<Callback, { pending: PendingLogin }>, oidc: OidcClientConfig) {
	const { pending } = callback;
	if (!callback.code || !pending.expiresAt || pending.expiresAt < Date.now() || oidc.clientType === "confidential")
		throw new Error(i18n.t("auth:oidcFailed"));
	const returnUrl = window.location.href;
	window.history.replaceState(window.history.state, "", pending.redirectUri + callback.fragment);
	try {
		const client = await publicClient(oidc, pending.redirectUri);
		try {
			if (!client.authenticated || !client.token) throw new Error(i18n.t("auth:oidcFailed"));
			const { data } = await adminRequest().json<{ data: unknown }>(`${authPath}/oidc/exchange`, {
				method: "POST",
				headers: { ...selection(pending.source), authorization: `Bearer ${client.token}` },
			});
			await acceptCookie(data);
		} finally {
			client.clearToken();
		}
	} finally {
		window.history.replaceState(window.history.state, "", returnUrl);
	}
}

async function autoLogin(entry?: LoginCapabilities["admin"]) {
	const automatic = entry?.sources?.find((s) => s.id === entry.automatic);
	if (automatic) {
		try {
			if (!sessionStorage.getItem(autoKey())) await startAdminSource(automatic);
		} catch {
			return i18n.t("auth:oidcFailed");
		}
	}
	return;
}
async function handleCallback(
	callback: Callback,
	config?: AdminAuthConfig,
	oidc?: OidcClientConfig,
	entry?: LoginCapabilities["admin"],
): Promise<string | undefined> {
	if ("pending" in callback && callback.pending.source) {
		const source = entry?.sources?.find((s) => s.id === callback.pending.source);
		if (!source?.redirectUri || fingerprint(source) !== callback.pending.client) return i18n.t("auth:oidcFailed");
		config = { mode: "oidc", redirectUri: source.redirectUri };
		oidc = source;
	}
	if (
		!config ||
		"invalid" in callback ||
		callback.pending.baseUrl !== adminBaseUrl() ||
		callback.pending.redirectUri !== config.redirectUri ||
		!validOidcFragment(new URLSearchParams(callback.fragment.slice(1)), oidc?.issuer)
	)
		return i18n.t("auth:oidcFailed");
	if (callback.pending.publicClient) {
		if (!oidc) return i18n.t("auth:oidcFailed");
		await finishPublic(callback, oidc);
		return;
	}
	const { pending, code } = callback;
	if (!code) {
		await post("/oidc/cancel", { state: pending.state }, pending.source);
		return i18n.t("auth:oidcFailed");
	}
	const input = OidcCompleteRequestSchema.parse({ state: pending.state, code, redirect_uri: config.redirectUri });
	const { data } = await post("/oidc/complete", input, pending.source);
	await acceptCookie(data);
}

export async function restoreAdminOidc(
	config?: AdminAuthConfig,
	callback?: Callback,
	oidc?: OidcClientConfig,
	entry?: LoginCapabilities["admin"],
): Promise<string | undefined> {
	try {
		if (!callback) {
			const { data } = await adminRequest().json<{ data: unknown }>("/api/admin/identity");
			setAdminSession(AdminCookieSessionViewSchema.parse(data));
			return;
		}
		return await handleCallback(callback, config, oidc, entry);
	} catch (error) {
		if (!callback && error instanceof KitError && error.status === 401) {
			return autoLogin(entry);
		}
		if (
			error instanceof KitError &&
			(error.details as { reason?: string } | undefined)?.reason === "oidc_admin_group_required"
		)
			return i18n.t("auth:oidcForbidden");
		return i18n.t("auth:oidcFailed");
	}
}

export async function logoutAdminOidc() {
	try {
		sessionStorage.setItem(autoKey(), "1");
	} catch {
		/* 无存储时不发起自动登录。 */
	}
	try {
		await adminRequest().response(`${authPath}/logout`, { method: "POST" });
	} catch (error) {
		if (!(error instanceof KitError && error.status === 401)) throw error;
	}
	setAdminSession(null);
}
