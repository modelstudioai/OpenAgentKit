import { createHash } from "node:crypto";
import type { MemberView } from "@openagentkit/sdk/protocol";

export interface AdminIdentity {
	/** 令牌主体使用 `admin:admin:<令牌指纹>`，企业主体使用 `admin:oidc:<身份摘要>`。 */
	subject: string;
	role: "admin";
}

export interface AuthenticatedAdminSession {
	tokenHash: string;
	authenticatedAt: string;
	identity: AdminIdentity;
	keycloakSub: string | null;
	memberId: string;
	loginMethod: "password" | "oidc";
	sessionId: string;
	expiresAt: string;
}

export function oidcSubjectKey(issuer: string, subject: string): string {
	return createHash("sha256")
		.update(JSON.stringify([issuer, subject]))
		.digest("hex");
}

export function oidcAdminSubject(subjectKey: string): string {
	return `admin:oidc:${subjectKey}`;
}

/** 终端用户身份：只由 server 的 IdentityProvider 解析；浏览器不持有该内部结构。 */
export interface Identity {
	subjectId: string;
	displayName?: string;
	tier?: string;
	metadata?: Record<string, unknown>;
}

export interface IdentityContext {
	/** 原始请求头或注入的凭据头。 */
	headers: Record<string, string>;
	/** 客户端提示（cookie / UA / 注入对象） */
	cookies?: Record<string, string>;
}

export interface IdentityProvider {
	readonly name: string;
	resolve(context: IdentityContext): Promise<Identity | null>;
}

export const MEMBER_TOKEN_PREFIX = "kit_member_";
export const KIT_SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
export const KIT_SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function sessionActivityExpiresAt(createdAt: string, now: number): string {
	const absolute = Date.parse(createdAt) + KIT_SESSION_MAX_AGE_MS;
	return new Date(Math.min(absolute, now + KIT_SESSION_IDLE_MS)).toISOString();
}

/** 可公开的跨标签页核对值，与数据库用于验证凭据的摘要隔离。 */
export function memberCookieSessionId(token: string): string {
	return createHash("sha256").update(`kit-session-id:${token}`).digest("hex");
}

export function identityForMember(member: MemberView): Identity {
	return { subjectId: member.member_id, displayName: member.display_name, tier: "member" };
}
