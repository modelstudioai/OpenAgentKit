import { createMemberAuthController } from "@openagentkit/sdk/auth";
import { resolveApiBaseUrl } from "@openagentkit/sdk/config";
import {
	errorFromResponse,
	isProtocolCompatible,
	KitError,
	KitServerAuthConfigSchema,
} from "@openagentkit/sdk/protocol";
import { createRequest } from "@openagentkit/sdk/request";
import { createKeycloakSession, restoreOidcReturnLocation } from "../features/auth/keycloak-session.ts";
import { createMemberSessionStorage, normalizeMemberApiBaseUrl } from "../features/auth/member-session-storage.ts";
import { createExampleClient } from "./backend.ts";
import { createExampleChatProvider } from "./chat-backend.ts";

/** 宿主注入 > ?api= > /api/config；启动先校验服务端协议，禁止静默混用版本。 */
export async function bootstrapClient(fetchImpl?: typeof fetch) {
	restoreOidcReturnLocation();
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
	const controller = createMemberAuthController({
		baseUrl,
		mode: auth.data.mode,
		oidc: createKeycloakSession(auth.data.oidc, baseUrl),
		storage: createMemberSessionStorage(baseUrl),
		fetchImpl,
		createChatProvider: createExampleChatProvider,
		createClient: createExampleClient,
	});
	return { controller, config, baseUrl };
}
