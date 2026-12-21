export {
	type MemberOidcOnboardingRequest,
	type MemberOidcProfile,
	MemberPasswordSchema,
	type MemberPasswordUpdateRequest,
	MemberUsernameSchema,
} from "../protocol/index.ts";
export type { ConfidentialOidcBrowser, ConfidentialOidcPending, ConfidentialOidcReturn } from "./confidential-oidc.ts";
export { type CookieMemberAuthOptions, createCookieMemberAuthController } from "./cookie-member-auth.ts";
export {
	createMemberAuthController,
	type MemberAuthController,
	type MemberAuthOptions,
	type MemberAuthSnapshot,
	type MemberOidcSession,
	type MemberSessionStorage,
	type StoredMemberSession,
} from "./member-auth.ts";
export { createMemberSessionStorage, normalizeMemberApiBaseUrl } from "./member-session-storage.ts";

/** 校验授权响应的单值参数。旧客户端允许省略 iss，显式值必须匹配交易。 */
export function validOidcFragment(params: Pick<URLSearchParams, "getAll" | "has" | "get">, issuer?: string) {
	return (
		Boolean(params.get("state")) &&
		["state", "code", "error", "iss"].every((key) => params.getAll(key).length <= 1) &&
		params.has("code") !== params.has("error") &&
		!params.has("access_token") &&
		!params.has("id_token") &&
		(!params.has("iss") || params.get("iss") === issuer)
	);
}
