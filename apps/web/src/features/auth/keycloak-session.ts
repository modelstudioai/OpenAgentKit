import type { MemberOidcSession, StoredMemberSession } from "@openagentkit/sdk/auth";
import { validOidcFragment } from "@openagentkit/sdk/auth";
import { KitError, type OidcClientConfig } from "@openagentkit/sdk/protocol";
import Keycloak, { type KeycloakTokenParsed } from "keycloak-js";
import { clearConfidentialRedirect } from "./confidential-keycloak-session.ts";

function assertSameOidcSession(previous: KeycloakTokenParsed | undefined, instance: Keycloak) {
	const next = instance.tokenParsed;
	if (previous?.sub && next && previous.sub === next.sub && previous.iss === next.iss && previous.sid === next.sid)
		return;
	instance.clearToken();
	throw new KitError("unauthorized", "企业登录身份已变更，请重新登录");
}

const returnKey = "kit:oidc:return:/";
const linkKey = "kit:oidc:link:/";

/** 关联意图仅限本标签页发起的这一次授权。公开会话标识不能单独用于登录。 */
export function createOidcLink(baseUrl: string, config: OidcClientConfig, callbackState?: string | null) {
	const scope = JSON.stringify([baseUrl, config.issuer, config.clientId]);
	let original: string | undefined;
	function consume() {
		if (window.kitDesktop?.role === "login") return callbackState ? window.kitDesktop.linkSessionId : undefined;
		if (!callbackState) return;
		const saved = window.sessionStorage.getItem(linkKey);
		if (!saved) return;
		window.sessionStorage.removeItem(linkKey);
		const record = JSON.parse(saved);
		if (record?.scope !== scope || record.state !== callbackState || typeof record.id !== "string" || !record.id)
			throw new KitError("unauthorized", "企业关联请求不匹配，请重新操作");
		return record.id as string;
	}
	return {
		sessionId: consume(),
		async start(id: string, login: () => Promise<void>) {
			if (original) throw new KitError("conflict", "正在关联企业账号");
			original = id;
			try {
				await login();
			} finally {
				original = undefined;
			}
		},
		redirect(state: string | null) {
			if (!state) throw new KitError("unauthorized", "企业登录缺少授权标识");
			if (original) window.sessionStorage.setItem(linkKey, JSON.stringify({ scope, state, id: original }));
			else window.sessionStorage.removeItem(linkKey);
		},
	};
}

function isCallback() {
	const params = new URLSearchParams(window.location.hash.slice(1));
	return params.has("state") && (params.has("code") || params.has("error"));
}

/** 在第一次读取 /api/config 之前恢复后端地址和应用深链，然后由适配器校验回调。 */
export function restoreOidcReturnLocation() {
	if (!isCallback()) return;
	const returnTo = window.sessionStorage.getItem(returnKey);
	window.sessionStorage.removeItem(returnKey);
	if (window.location.href.split("#")[0] !== window.location.origin + "/") {
		discardKeycloakCallback();
		throw new KitError("unauthorized", "企业登录回调地址不匹配");
	}
	if (!returnTo) return;
	try {
		const url = new URL(returnTo, window.location.origin);
		if (url.origin !== window.location.origin) return;
		url.hash = window.location.hash;
		window.history.replaceState(window.history.state, "", url);
	} catch {
		/* 返回地址不可用时，由 Keycloak 继续处理当前页的回调。 */
	}
}

/** 部署已关闭企业登录时，清理尚未消费的公开客户端回调。 */
export function discardKeycloakCallback() {
	if (!isCallback()) return;
	const url = new URL(window.location.href);
	url.hash = "";
	window.history.replaceState(window.history.state, "", url);
}

export function createKeycloakSession(
	config: OidcClientConfig,
	redirect?: (state: string | null) => void,
): MemberOidcSession {
	const issuer = new URL(config.issuer);
	const realmPath = issuer.pathname.match(/^(.*)\/realms\/([A-Za-z0-9._-]+)$/);
	const prefix = realmPath?.[1] ?? "";
	const realm = realmPath?.[2] ?? "";
	if (!realm) throw new Error("企业登录地址缺少 Keycloak Realm");
	const redirectUri = `${window.location.origin}/`;
	let client: Keycloak | undefined;
	let initialized: Promise<Keycloak> | undefined;
	let generation = 0;

	function saveReturnLocation() {
		clearConfidentialRedirect();
		const { pathname, search } = window.location;
		window.sessionStorage.setItem(returnKey, pathname + search);
	}

	function initialize() {
		if (initialized) return initialized;
		if (isCallback() && !validOidcFragment(new URLSearchParams(window.location.hash.slice(1)), config.issuer)) {
			discardKeycloakCallback();
			throw new KitError("unauthorized", "企业登录回调无效");
		}
		const instance = new Keycloak({ url: `${issuer.origin}${prefix}`, realm, clientId: config.clientId });
		client = instance;
		initialized = instance
			.init({
				flow: "standard",
				pkceMethod: "S256",
				responseMode: "fragment",
				checkLoginIframe: false,
				redirectUri,
			})
			.then(() => instance)
			.catch(() => {
				initialized = undefined;
				window.sessionStorage.removeItem(returnKey);
				throw new Error("无法完成企业登录，请检查 Keycloak 连接后重试");
			});
		return initialized;
	}

	function accessToken(instance: Keycloak): StoredMemberSession | null {
		const seconds = instance.tokenParsed?.exp;
		return instance.token && typeof seconds === "number"
			? { access_token: instance.token, expires_at: new Date(seconds * 1000).toISOString() }
			: null;
	}

	return {
		async restore() {
			if (!isCallback()) return null;
			const epoch = generation;
			const instance = await initialize();
			if (epoch !== generation) {
				instance.clearToken();
				return null;
			}
			return accessToken(instance);
		},
		async login() {
			const instance = await initialize();
			saveReturnLocation();
			try {
				const url = new URL(await instance.createLoginUrl({ redirectUri, prompt: "login" }));
				redirect?.(url.searchParams.get("state"));
				window.location.assign(url.href);
			} catch {
				window.sessionStorage.removeItem(returnKey);
				throw new Error("无法打开企业登录，请重试");
			}
		},
		async refresh() {
			const epoch = generation;
			const instance = await initialize();
			const previous = instance.tokenParsed;
			try {
				await instance.updateToken(-1);
			} catch (error) {
				const response = error instanceof Error && "response" in error ? error.response : undefined;
				if (response instanceof Response && (response.status === 429 || response.status >= 500))
					throw new KitError("provider_error", "暂时无法续期企业登录，请稍后重试", { retryable: true });
				throw error;
			}
			if (epoch !== generation) {
				instance.clearToken();
				throw new Error("企业登录已结束");
			}
			assertSameOidcSession(previous, instance);
			const token = accessToken(instance);
			if (!token) throw new Error("企业登录已失效，请重新登录");
			return token;
		},
		clear() {
			generation++;
			client?.clearToken();
			client = undefined;
			initialized = undefined;
			try {
				window.sessionStorage.removeItem(returnKey);
			} catch {
				/* 密码或 Cookie 登录可以与禁用 Web Storage 同时使用。 */
			}
		},
	};
}
