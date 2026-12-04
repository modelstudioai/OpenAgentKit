import {
	type AdminAuthConfig,
	AdminCookieSessionViewSchema,
	KitError,
	OidcCompleteRequestSchema,
	OidcStartViewSchema,
} from "@openagentkit/sdk/protocol";
import i18n from "i18next";
import { adminBaseUrl } from "./auth.ts";
import { adminRequest, setAdminSession } from "./kit.ts";

const pendingKey = "kit.console.oidc";
const authPath = "/api/admin/auth";
interface PendingLogin {
	state: string;
	redirectUri: string;
	baseUrl: string;
	returnUrl: string;
}
type Callback = { pending: PendingLogin; code: string | null } | { invalid: true };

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
				state: pending.state,
				redirectUri: pending.redirectUri,
				baseUrl: pending.baseUrl,
				returnUrl: pending.returnUrl,
			};
		}
	} catch {
		// 失去当前标签页的登录交易后，需要从登录页重新发起。
	}
}

/** 清除授权码，回到发起登录的管理页面及后端地址，再读取公开配置。 */
export function takeAdminOidcCallback(): Callback | undefined {
	const current = new URL(window.location.href);
	const params = new URLSearchParams(current.hash.slice(1));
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
	return { pending, code: params.has("error") ? null : params.get("code") };
}

function post(path: string, data: object) {
	return adminRequest().json<{ data: unknown }>(`${authPath}${path}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(data),
	});
}

export async function startAdminOidc(config: AdminAuthConfig) {
	if (new URL(config.redirectUri).origin !== window.location.origin)
		throw new Error(i18n.t("auth:oidcRedirectMismatch"));
	const { data } = await post("/oidc/start", { redirect_uri: config.redirectUri });
	const started = OidcStartViewSchema.parse(data);
	if (!started.state) throw new Error(i18n.t("auth:oidcFailed"));
	const pending: PendingLogin = {
		state: started.state,
		baseUrl: adminBaseUrl(),
		redirectUri: config.redirectUri,
		returnUrl: window.location.href,
	};
	sessionStorage.setItem(pendingKey, JSON.stringify(pending));
	window.location.assign(started.authorization_url);
}

export async function restoreAdminOidc(config: AdminAuthConfig, callback?: Callback): Promise<string | undefined> {
	try {
		if (!callback) {
			const { data } = await adminRequest().json<{ data: unknown }>("/api/admin/identity");
			setAdminSession(AdminCookieSessionViewSchema.parse(data));
			return;
		}
		if (
			"invalid" in callback ||
			callback.pending.baseUrl !== adminBaseUrl() ||
			callback.pending.redirectUri !== config.redirectUri
		)
			return i18n.t("auth:oidcFailed");
		const { pending, code } = callback;
		if (!code) {
			await post("/oidc/cancel", { state: pending.state });
			return i18n.t("auth:oidcFailed");
		}
		const input = OidcCompleteRequestSchema.parse({ state: pending.state, code, redirect_uri: config.redirectUri });
		const { data } = await post("/oidc/complete", input);
		setAdminSession(AdminCookieSessionViewSchema.parse(data));
	} catch (error) {
		if (!callback && error instanceof KitError && error.status === 401) return;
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
		await adminRequest().response(`${authPath}/logout`, { method: "POST" });
	} catch (error) {
		if (!(error instanceof KitError && error.status === 401)) throw error;
	}
	setAdminSession(null);
}
