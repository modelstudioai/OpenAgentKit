import { createCookieMemberAuthController, normalizeMemberApiBaseUrl } from "@openagentkit/sdk/auth";
import { resolveApiBaseUrl } from "@openagentkit/sdk/config";
import {
	errorFromResponse,
	isProtocolCompatible,
	KitError,
	KitServerAuthConfigSchema,
} from "@openagentkit/sdk/protocol";
import { createRequest } from "@openagentkit/sdk/request";
import { createBrowserSessionEvents } from "../features/auth/browser-session.ts";
import {
	captureConfidentialCallback,
	createConfidentialKeycloakSession,
} from "../features/auth/confidential-keycloak-session.ts";
import { createKeycloakSession, restoreOidcReturnLocation } from "../features/auth/keycloak-session.ts";
import { createExampleClient } from "./backend.ts";
import { createExampleChatProvider } from "./chat-backend.ts";

/** 宿主注入 > ?api= > /api/config；启动先校验服务端协议，禁止静默混用版本。 */
export async function bootstrapClient(fetchImpl?: typeof fetch) {
	const callback = captureConfidentialCallback();
	if (!callback) restoreOidcReturnLocation();
	const queryApi = new URLSearchParams(window.location.search).get("api") ?? undefined;
	const probeBase = normalizeMemberApiBaseUrl(resolveApiBaseUrl(queryApi), window.location.origin);
	const config = await createExampleClient(
		createRequest({ baseUrl: probeBase, fetchImpl, mapHttpError: errorFromResponse }),
	).config();
	if (!isProtocolCompatible(config.protocolVersion))
		throw new KitError("conflict", "客户端与服务端协议版本不兼容，请同步升级");
	const baseUrl = normalizeMemberApiBaseUrl(resolveApiBaseUrl(queryApi, config), window.location.origin);
	const auth = KitServerAuthConfigSchema.safeParse(config.auth);
	if (!auth.success) throw new KitError("conflict", "体验页需要同时支持密码登录和企业登录的 Kit Server，请同步升级");
	const { mode, oidc, passwordLogin } = auth.data;
	if (callback && oidc.clientType !== "confidential")
		throw new KitError("unauthorized", "企业登录回调配置已变更，请重新登录");
	const controller = createCookieMemberAuthController({
		baseUrl,
		mode,
		passwordLogin,
		oidc: oidc.clientType !== "confidential" ? createKeycloakSession(oidc) : undefined,
		confidentialOidc:
			oidc.clientType === "confidential" ? createConfidentialKeycloakSession(oidc, baseUrl, callback) : undefined,
		events: createBrowserSessionEvents(baseUrl, oidc),
		fetchImpl,
		createChatProvider: createExampleChatProvider,
		createClient: createExampleClient,
	});
	return { controller, config, baseUrl };
}
