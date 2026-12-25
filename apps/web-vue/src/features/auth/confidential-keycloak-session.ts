import type { ConfidentialOidcBrowser, ConfidentialOidcPending, ConfidentialOidcReturn } from "@openagentkit/sdk/auth";
import { validOidcFragment } from "@openagentkit/sdk/auth";
import { KitError, type OidcClientConfig } from "@openagentkit/sdk/protocol";

interface RedirectRecord {
	scope: string;
	state: string;
	pathname?: string;
	search: string;
	hash: string;
	previousSessionId?: string;
}

interface CapturedCallback {
	source: RedirectRecord;
	response: URLSearchParams;
}

const redirectKey = "kit:oidc:redirect:/";
const invalidCallback = () => new KitError("unauthorized", "企业登录回调与本标签页不匹配，请重新登录");

/** 开始下一次公开客户端登录时，丢弃本标签已放弃的机密登录跳转。 */
export function clearConfidentialRedirect() {
	window.sessionStorage.removeItem(redirectKey);
}

function readCallback() {
	const params = new URLSearchParams(window.location.hash.slice(1));
	return params.has("code") || params.has("error") ? params : undefined;
}

function replaceLocation(search: string, hash: string, pathname = window.location.pathname) {
	const url = new URL(window.location.href);
	url.pathname = pathname;
	url.search = search;
	url.hash = hash;
	window.history.replaceState(window.history.state, "", url);
}

/** 授权码仅留在内存。在读取 /api/config 前清理地址栏，并恢复发起登录时的 API 与深链。 */
export function captureConfidentialCallback(): CapturedCallback | undefined {
	const response = readCallback();
	if (!response) return;
	const stored = window.sessionStorage.getItem(redirectKey);
	if (!stored) return; // 已有公开客户端由 keycloak-js 自行校验及清理回调。
	let source: RedirectRecord;
	try {
		if (window.location.href.split("#")[0] !== window.location.origin + "/") throw invalidCallback();
		source = JSON.parse(stored) as RedirectRecord;
	} catch {
		clearConfidentialRedirect();
		replaceLocation(window.location.search, "");
		throw invalidCallback();
	}
	clearConfidentialRedirect();
	replaceLocation(source.search, source.hash, source.pathname);
	return { source, response };
}

function validateCallback(captured: CapturedCallback, scope: string, issuer: string): ConfidentialOidcReturn {
	const { source, response } = captured;
	const state = response.get("state");
	if (!state || source.scope !== scope || source.state !== state || !validOidcFragment(response, issuer))
		throw invalidCallback();
	if (response.has("error")) return { kind: "cancel", state, previousSessionId: source.previousSessionId };
	const code = response.get("code");
	if (!code) throw invalidCallback();
	return { kind: "code", code, state, previousSessionId: source.previousSessionId };
}

export function createConfidentialKeycloakSession(
	config: OidcClientConfig,
	baseUrl: string,
	captured: CapturedCallback | undefined,
	saveIntent?: (state: string) => void,
): ConfidentialOidcBrowser {
	const redirectUri = `${window.location.origin}/`;
	const scope = JSON.stringify([baseUrl, config.issuer, config.clientId, redirectUri]);
	const pendingKey = `kit:oidc:pending:${scope}`;
	function restore(): ConfidentialOidcReturn | null {
		if (captured) {
			const callback = captured;
			captured = undefined;
			return validateCallback(callback, scope, config.issuer);
		}
		if (readCallback()) {
			replaceLocation(window.location.search, "");
			throw invalidCallback();
		}
		try {
			const saved = window.sessionStorage.getItem(pendingKey);
			if (!saved) return null;
			const pending = JSON.parse(saved) as ConfidentialOidcPending;
			if (pending.kind === "onboarding" && typeof pending.state === "string" && typeof pending.expires_at === "string")
				return pending;
		} catch {
			/* 没有可用的标签页暂态时，已登录用户仍能用 /me 恢复 Kit Cookie。 */
		}
		return null;
	}
	return {
		redirectUri,
		restore,
		redirect(authorizationUrl, previousSessionId, startState) {
			const url = new URL(authorizationUrl);
			const endpoint = new URL(config.authorizationEndpoint ?? `${config.issuer}/protocol/openid-connect/auth`);
			const urlState = url.searchParams.get("state");
			const state = startState ?? urlState;
			const parametersMatch = url.searchParams.has("request_uri")
				? url.searchParams.size === 2 && Boolean(startState && url.searchParams.get("request_uri"))
				: url.searchParams.get("redirect_uri") === redirectUri && urlState === state;
			if (
				url.origin !== endpoint.origin ||
				url.pathname !== endpoint.pathname ||
				url.username ||
				url.password ||
				url.searchParams.get("client_id") !== config.clientId ||
				!parametersMatch ||
				typeof state !== "string" ||
				!state
			)
				throw new KitError("provider_error", "企业登录授权地址与当前配置不一致");
			const record: RedirectRecord = {
				scope,
				state,
				pathname: window.location.pathname,
				search: window.location.search,
				hash: window.location.hash,
				previousSessionId,
			};
			saveIntent?.(state);
			window.sessionStorage.setItem(redirectKey, JSON.stringify(record));
			window.location.assign(url.href);
		},
		savePending({ kind, state, expires_at, previousSessionId }) {
			window.sessionStorage.setItem(pendingKey, JSON.stringify({ kind, state, expires_at, previousSessionId }));
		},
		clear() {
			try {
				window.sessionStorage.removeItem(pendingKey);
			} catch {
				/* 禁止 Web Storage 时，仍应允许已建立的 Kit 会话退出。 */
			}
		},
	};
}
