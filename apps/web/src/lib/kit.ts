import { createCookieMemberAuthController, normalizeMemberApiBaseUrl } from "@openagentkit/sdk/auth";
import { resolveApiBaseUrl } from "@openagentkit/sdk/config";
import {
	errorFromResponse,
	isProtocolCompatible,
	KitError,
	KitServerAuthConfigSchema,
	type LoginSource,
	readLoginCapabilities,
} from "@openagentkit/sdk/protocol";
import { createRequest } from "@openagentkit/sdk/request";
import { createBrowserSessionEvents } from "../features/auth/browser-session.ts";
import {
	captureConfidentialCallback,
	createConfidentialKeycloakSession,
} from "../features/auth/confidential-keycloak-session.ts";
import { mayRestoreCookie, rememberProvider, validateDesktopProvider } from "../features/auth/desktop-session.ts";
import {
	createKeycloakSession,
	createOidcLink,
	discardKeycloakCallback,
	restoreOidcReturnLocation,
} from "../features/auth/keycloak-session.ts";
import { createExampleClient } from "./backend.ts";
import { createExampleChatProvider } from "./chat-backend.ts";

function callbackState(response?: URLSearchParams) {
	const params = response ?? new URLSearchParams(window.location.hash.slice(1));
	if (params.has("code") || params.has("error")) return params.get("state");
}

function fingerprint(source: LoginSource) {
	return JSON.stringify([source.id, source.issuer, source.clientId, source.clientType, source.authorizationEndpoint]);
}
function canSelect(host: Window["kitDesktop"]) {
	return !host || (host.role === "main" ? host.supportsLoginSources : host.provider?.id);
}
function readIntent(key: string, host: Window["kitDesktop"], items?: LoginSource[], state?: string | null) {
	return (items?.length || state) && host?.role !== "main" ? window.sessionStorage.getItem(key) : null;
}
function sourceSelection(
	baseUrl: string,
	state: string | null | undefined,
	{ sources, legacy, automatic }: ReturnType<typeof readLoginCapabilities>["member"],
) {
	const host = window.kitDesktop;
	const enabled = canSelect(host);
	const items = enabled ? sources : undefined;
	const key = `kit:login-source:${baseUrl}`;
	const saved = readIntent(key, host, items, state);
	const intent = saved ? (JSON.parse(saved) as { id: string; state: string; fingerprint: string }) : undefined;
	const selected =
		host?.role === "login"
			? items?.find((s) => s.id === host.provider?.id)
			: (items?.find((s) => s.id === intent?.id) ?? items?.find((s) => s.id === legacy));
	if (
		state &&
		(items?.length || intent) &&
		(!intent || !selected || intent.state !== state || intent.fingerprint !== fingerprint(selected))
	) {
		window.sessionStorage.removeItem(key);
		discardKeycloakCallback();
		throw new KitError("unauthorized", "企业登录来源已变更，请重新登录");
	}

	const links = new Map<string, ReturnType<typeof createOidcLink>>();
	function linkFor(source: LoginSource) {
		let link = links.get(source.id);
		if (!link) {
			link = createOidcLink(baseUrl, source);
			links.set(source.id, link);
		}
		return link;
	}
	function remember(source: LoginSource) {
		return (next: string | null) => {
			if (!next) throw new KitError("unauthorized", "缺少登录交易");
			links.get(source.id)?.redirect(next);
			window.sessionStorage.setItem(
				key,
				JSON.stringify({
					id: source.id,
					state: next,
					fingerprint: fingerprint(source),
				}),
			);
		};
	}

	return {
		selected,
		remember,
		linkFor,
		sources:
			items?.length && selected
				? {
						items,
						current: selected.id,
						automatic: !host && !intent && !state ? automatic : undefined,
						create(source: LoginSource) {
							if (host) throw new KitError("forbidden", "桌面登录须使用认证窗口");
							return source.clientType === "confidential"
								? { confidentialOidc: createConfidentialKeycloakSession(source, baseUrl, undefined, remember(source)) }
								: { oidc: createKeycloakSession(source, remember(source)) };
						},
					}
				: undefined,
	};
}

function automaticLogin(host: Window["kitDesktop"], automatic?: string) {
	return host?.role === "main" && host.supportsLoginSources ? automatic : undefined;
}
function backendOverride() {
	if (window.kitDesktop) return;
	return new URLSearchParams(window.location.search).get("api") ?? undefined;
}

async function loginContext(fetchImpl?: typeof fetch) {
	const host = window.kitDesktop;
	if (host?.role === "main" && callbackState() !== undefined) {
		discardKeycloakCallback();
		throw new KitError("unauthorized", "主窗口不接受授权回调");
	}
	const callback = host?.role === "main" ? undefined : captureConfidentialCallback();
	if (!callback) restoreOidcReturnLocation();
	const queryApi = backendOverride();
	const probeBase = normalizeMemberApiBaseUrl(resolveApiBaseUrl(queryApi), window.location.origin);
	const config = await createExampleClient(
		createRequest({ baseUrl: probeBase, fetchImpl, mapHttpError: errorFromResponse }),
	).config();
	if (!isProtocolCompatible(config.protocolVersion))
		throw new KitError("conflict", "客户端与服务端协议版本不兼容，请同步升级");
	const baseUrl = normalizeMemberApiBaseUrl(resolveApiBaseUrl(queryApi, config), window.location.origin);
	const auth = KitServerAuthConfigSchema.safeParse(config.auth);
	if (!auth.success) throw new KitError("conflict", "体验页需要有效的 Kit 成员认证配置，请同步升级");
	return { host, callback, config, baseUrl, auth };
}
/** 宿主注入 > ?api= > /api/config；启动先校验服务端协议，禁止静默混用版本。 */
export async function bootstrapClient(fetchImpl?: typeof fetch) {
	const { host, callback, config, baseUrl, auth } = await loginContext(fetchImpl);
	const { mode } = auth.data;
	const entry = readLoginCapabilities(config).member;
	const { passwordLogin, registration } = entry;
	const { selected, remember, sources, linkFor } = sourceSelection(baseUrl, callbackState(callback?.response), entry);
	const provider = selected ?? (auth.data.mode === "oidc" ? auth.data.oidc : undefined);
	validateDesktopProvider(host?.role === "login" ? host.provider : undefined, provider, selected);
	const oidc = host?.role === "main" ? undefined : provider;
	if (callback && oidc && oidc.clientType !== "confidential")
		throw new KitError("unauthorized", "企业登录回调配置已变更，请重新登录");
	if (!oidc && !callback) discardKeycloakCallback();
	const link = oidc && createOidcLink(baseUrl, oidc, callbackState(callback?.response));
	function save(next: string | null) {
		if (host?.role === "login" && host.authorize && (!next || !host.authorize(next)))
			throw new KitError("unauthorized", "认证窗口已失效");
		if (selected) remember(selected)(next);
		link?.redirect(next);
	}
	const controller = createCookieMemberAuthController({
		sources,
		baseUrl,
		mode,
		passwordLogin,
		registration,
		restoreExistingCookie: mayRestoreCookie(),
		linkSessionId: link?.sessionId,
		oidc: oidc && oidc.clientType !== "confidential" ? createKeycloakSession(oidc, save) : undefined,
		confidentialOidc:
			oidc?.clientType === "confidential"
				? createConfidentialKeycloakSession(oidc, baseUrl, callback, save)
				: undefined,
		events: createBrowserSessionEvents(baseUrl, oidc),
		fetchImpl,
		createChatProvider: createExampleChatProvider,
		createClient: createExampleClient,
	});
	rememberProvider(
		controller,
		provider,
		link &&
			((id, sourceId) => {
				const source = entry.sources?.find((s) => s.id === sourceId);
				if (sourceId !== undefined && !source) throw new KitError("forbidden", "登录方式不可用");
				return source
					? linkFor(source).start(id, () => controller.loginWithSource!(source.id))
					: link.start(id, controller.loginWithOidc);
			}),
		automaticLogin(host, entry.automatic),
	);
	return { controller, config, baseUrl };
}
