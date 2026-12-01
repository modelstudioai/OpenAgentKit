import { createHash, timingSafeEqual } from "node:crypto";
import { KitError } from "@openagentkit/sdk/protocol";
import type { Context } from "hono";
import type { AdminIdentity, AdminRole, AppEnv } from "../app-env.ts";
import type { ServerConfig } from "../config.ts";
import { type Identity, identityForMember } from "../identity/types.ts";
import { MEMBER_TOKEN_PREFIX } from "./member-auth.ts";

/** 体验页接受 Kit 成员令牌和已绑定成员的 Keycloak access token。 */
export async function resolveIdentity(c: Context<AppEnv>): Promise<Identity> {
	const auth = c.req.header("authorization");
	const token = auth?.startsWith("Bearer ") ? auth.slice(7) : undefined;
	if (!token) throw new KitError("unauthorized", "请先登录");

	const { memberAuth, oidcAuth } = c.get("services");
	if (token.startsWith(MEMBER_TOKEN_PREFIX)) {
		const resolved = await memberAuth.resolve(token);
		c.set("memberSession", resolved.session);
		return resolved.view.identity;
	}
	const grant = await oidcAuth.resolve(token);
	c.set("oidcMember", grant);
	return identityForMember(grant.member);
}

function principalId(token: string, role: AdminRole): string {
	return `admin:${role}:${createHash("sha256").update(token).digest("hex").slice(0, 8)}`;
}

function bearerOf(c: Context<AppEnv>): string {
	const auth = c.req.header("authorization");
	if (!auth?.startsWith("Bearer ")) throw new KitError("unauthorized", "缺少管理端令牌");
	return auth.slice(7);
}

/**
 * 管理端身份：多令牌 + 角色（`ADMIN_TOKEN` 恒为 admin，`KIT_ADMIN_TOKENS` 可追加 auditor）。
 * 常量时间比较；命中后只暴露指纹，令牌本身不进上下文、不进审计、不进日志。
 * 接企业 SSO/RBAC 时替换本函数即可。
 */
export function resolveAdminIdentity(c: Context<AppEnv>, config: ServerConfig): AdminIdentity {
	if (config.adminPrincipals.length === 0) {
		throw new KitError("unauthorized", "服务端未配置 ADMIN_TOKEN / KIT_ADMIN_TOKENS");
	}
	const given = Buffer.from(bearerOf(c));
	for (const principal of config.adminPrincipals) {
		const want = Buffer.from(principal.token);
		if (given.length === want.length && timingSafeEqual(given, want)) {
			return { subject: principalId(principal.token, principal.role), role: principal.role };
		}
	}
	throw new KitError("forbidden", "管理端令牌无效");
}

/** 路由内取管理端身份：中间件（app.ts）已解析并做过角色闸门，这里优先复用上下文。 */
export function requireAdmin(c: Context<AppEnv>, config: ServerConfig): AdminIdentity {
	return c.get("admin") ?? resolveAdminIdentity(c, config);
}

/**
 * 写操作闸门：auditor 是**只读**角色（看转写、看运营数据、导出），不能改 agent、不能放量、
 * 不能执行任何破坏性动作。中间件已按 method 统一拦截，这里给需要显式声明的路由做纵深防御。
 */
export function requireAdminWrite(c: Context<AppEnv>, config: ServerConfig): AdminIdentity {
	const identity = requireAdmin(c, config);
	if (identity.role !== "admin") throw new KitError("forbidden", "auditor 是只读角色，不能执行写操作");
	return identity;
}
