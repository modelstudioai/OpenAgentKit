import { createHash, timingSafeEqual } from "node:crypto";
import { KitError } from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "../config.ts";
import type { MemberAuthService, SessionTransport } from "../service/shared/member-auth.ts";
import { type AdminIdentity, type Identity, MEMBER_TOKEN_PREFIX } from "../utils/identity-types.ts";
import { cookieToken, sessionIdHeader, sessionTransport } from "./member-cookie.ts";
import type { KitRequest } from "./request.ts";
import type { RouteAccess } from "./routes.ts";

type HeaderReader = { header(name: string): string | undefined };
type MemberSessionAccess = Extract<RouteAccess, { kind: "member" }>["session"];

function bearerBusinessActivity(request: KitRequest) {
	if (!request.path.startsWith("/api/kit/") || request.path.startsWith("/api/kit/auth/")) return false;
	if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) return true;
	// 会话目录、文件状态、事件及工具审批会被后台轮询。只将明确的主动读取计入活动。
	return (
		request.method === "GET" && /^\/api\/kit\/(?:agents(?:\/[^/]+)?|plaza|files\/[^/]+\/download)$/.test(request.path)
	);
}

function checkCookieSessionId(request: KitRequest, access: MemberSessionAccess, actual?: string) {
	const expected = request.header(sessionIdHeader);
	if (access === "restore" && request.method === "GET" && expected === undefined) return;
	if (!expected || expected !== actual) throw new KitError("unauthorized", "当前浏览器会话已变更，请重新登录");
}

async function resolveMember(
	request: KitRequest,
	config: ServerConfig,
	memberAuth: MemberAuthService,
	transport: SessionTransport,
	token: string,
	access: MemberSessionAccess,
) {
	const options = {
		transport,
		passwordLogin: config.passwordLogin,
		oidcIssuer: config.oidc?.issuer,
	};
	let resolved = await memberAuth.resolve(token, {
		...options,
		activity: transport === "bearer" && bearerBusinessActivity(request),
	});
	if (transport === "cookie") checkCookieSessionId(request, access, resolved.view.session_id);
	if (access === "activity") {
		resolved = await memberAuth.resolve(token, { ...options, activity: true });
	}
	request.memberSession = resolved.session;
	request.memberAuthView = resolved.view;
	request.authExpiresAt = resolved.session.expires_at;
	return resolved.view.identity;
}

/** 员工业务请求使用 Kit 签发的会话。 */
export async function resolveIdentity(
	request: KitRequest,
	config: ServerConfig,
	memberAuth: MemberAuthService,
	access?: MemberSessionAccess,
): Promise<Identity> {
	const auth = request.header("authorization");
	const transport = sessionTransport(request);
	if (transport === "cookie") {
		if (auth) throw new KitError("unauthorized", "不能同时使用 Cookie 和 Bearer 身份");
		const token = cookieToken(request, config);
		if (!token) throw new KitError("unauthorized", "请先登录");
		return resolveMember(request, config, memberAuth, transport, token, access);
	}
	if (cookieToken(request, config)) throw new KitError("unauthorized", "请明确选择 Cookie 会话");
	const token = auth?.startsWith("Bearer ") ? auth.slice(7) : undefined;
	if (token?.startsWith(MEMBER_TOKEN_PREFIX))
		return resolveMember(request, config, memberAuth, transport, token, access);
	throw new KitError("unauthorized", "请使用 Kit 成员会话");
}

function principalId(token: string): string {
	return `admin:admin:${createHash("sha256").update(token).digest("hex").slice(0, 8)}`;
}

function bearerOf(request: HeaderReader): string {
	const auth = request.header("authorization");
	if (!auth?.startsWith("Bearer ")) throw new KitError("unauthorized", "缺少管理端令牌");
	return auth.slice(7);
}

/**
 * 管理端 Bearer 可配置多个令牌，所有有效令牌的身份都是 admin。
 * 常量时间比较；命中后只暴露指纹，令牌本身不进上下文、不进审计、不进日志。
 */
export function resolveAdminIdentity(request: HeaderReader, config: ServerConfig): AdminIdentity {
	const given = Buffer.from(bearerOf(request));
	for (const principal of config.adminPrincipals) {
		const want = Buffer.from(principal.token);
		if (given.length !== want.length || !timingSafeEqual(given, want)) continue;
		// 宿主可直接向 createApp 提供配置。首次匹配到的旧角色也必须停用。
		if (principal.role !== "admin") break;
		if (principal.machineId) {
			if (
				request.header("origin") ||
				request.header("sec-fetch-site") ||
				request.header("cookie") ||
				request.header("x-kit-session")
			)
				throw new KitError("forbidden", "机器凭据只允许独立的服务请求");
			return {
				subject: `admin:svc:${createHash("sha256").update(principal.machineId).digest("hex")}`,
				role: "admin",
			};
		}
		return { subject: principalId(principal.token), role: principal.role };
	}
	throw new KitError("forbidden", "管理端令牌无效");
}

/** 读取 HTTP 入口已认证的管理端主体。 */
export function requireAdmin(request: { admin: AdminIdentity }): AdminIdentity {
	return request.admin;
}
