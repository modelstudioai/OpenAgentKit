import { createCookieMemberAuthController, normalizeMemberApiBaseUrl } from "@openagentkit/sdk/auth";
import { resolveApiBaseUrl } from "@openagentkit/sdk/config";
import {
	errorFromResponse,
	isProtocolCompatible,
	KitError,
	KitServerAuthConfigSchema,
	readLoginCapabilities,
} from "@openagentkit/sdk/protocol";
import { createRequest } from "@openagentkit/sdk/request";
import { createBrowserSessionEvents } from "../features/auth/browser-session.ts";
import {
	captureConfidentialCallback,
	createConfidentialKeycloakSession,
} from "../features/auth/confidential-keycloak-session.ts";
import { mayRestoreCookie, rememberProvider } from "../features/auth/desktop-session.ts";
import {
	createKeycloakSession,
	discardKeycloakCallback,
	restoreOidcReturnLocation,
} from "../features/auth/keycloak-session.ts";
import { createExampleClient } from "./backend.ts";
import { createExampleChatProvider } from "./chat-backend.ts";

/** 宿主注入 > ?api= > /api/config；启动先校验服务端协议，禁止静默混用版本。 */
export async function bootstrapClient(fetchImpl?: typeof fetch) {
	const callback = captureConfidentialCallback();
	if (!callback) restoreOidcReturnLocation();
	const queryApi = window.kitDesktop
		? undefined
		: (new URLSearchParams(window.location.search).get("api") ?? undefined);
	const probeBase = normalizeMemberApiBaseUrl(resolveApiBaseUrl(queryApi), window.location.origin);
	const config = await createExampleClient(
		createRequest({ baseUrl: probeBase, fetchImpl, mapHttpError: errorFromResponse }),
	).config();
	if (!isProtocolCompatible(config.protocolVersion))
		throw new KitError("conflict", "客户端与服务端协议版本不兼容，请同步升级");
	const baseUrl = normalizeMemberApiBaseUrl(resolveApiBaseUrl(queryApi, config), window.location.origin);
	const auth = KitServerAuthConfigSchema.safeParse(config.auth);
	if (!auth.success) throw new KitError("conflict", "体验页需要有效的 Kit 成员认证配置，请同步升级");
	const { mode } = auth.data;
	const { passwordLogin } = readLoginCapabilities(config).member;
	const oidc = auth.data.mode === "oidc" ? auth.data.oidc : undefined;
	if (callback && oidc && oidc.clientType !== "confidential")
		throw new KitError("unauthorized", "企业登录回调配置已变更，请重新登录");
	if (!oidc && !callback) discardKeycloakCallback();
	const controller = createCookieMemberAuthController({
		baseUrl,
		mode,
		passwordLogin,
		restoreExistingCookie: mayRestoreCookie(),
		oidc: oidc && oidc.clientType !== "confidential" ? createKeycloakSession(oidc) : undefined,
		confidentialOidc:
			oidc?.clientType === "confidential" ? createConfidentialKeycloakSession(oidc, baseUrl, callback) : undefined,
		events: createBrowserSessionEvents(baseUrl, oidc),
		fetchImpl,
		createChatProvider: createExampleChatProvider,
		createClient: createExampleClient,
	});
	if (window.kitDesktop) rememberProvider(controller, oidc);
	return { controller, config, baseUrl };
}
