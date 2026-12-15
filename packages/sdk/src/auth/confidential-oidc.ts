import type { MemberOidcProfile } from "../protocol/index.ts";
/** 可在本标签刷新后恢复的首次登录信息。真正的身份凭证由服务端保管。 */
export interface ConfidentialOidcPending {
	kind: "onboarding";
	profile?: MemberOidcProfile;
	state: string;
	expires_at: string;
	previousSessionId?: string;
}

export type ConfidentialOidcReturn =
	| ConfidentialOidcPending
	| { kind: "code"; state: string; code: string; previousSessionId?: string }
	| { kind: "cancel"; state: string; previousSessionId?: string };

/** 宿主处理跳转、地址栏及标签页的短期状态，认证请求通过显式 Kit Client 发往服务端。 */
export interface ConfidentialOidcBrowser {
	redirectUri: string;
	redirect(authorizationUrl: string, previousSessionId?: string, startState?: string): void;
	restore(): ConfidentialOidcReturn | null;
	savePending(pending: ConfidentialOidcPending): void;
	clear(): void;
}
