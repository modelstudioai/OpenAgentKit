import { Controller, Inject } from "@nestjs/common";
import {
	AdminCookieSessionViewSchema,
	AdminIdentityViewSchema,
	KitError,
	OidcCompleteRequestSchema,
	OidcStartRequestSchema,
	OidcStartViewSchema,
} from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "../../config.ts";
import {
	cookieToken,
	requireOidcCookieOrigin,
	sessionHeader,
	sessionIdHeader,
	setSessionCookie,
} from "../../http/member-cookie.ts";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { AdminSessionService } from "../../service/shared/admin-session.ts";
import { ConfidentialOidcService } from "../../service/shared/confidential-oidc.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";
import { adminErrors } from "./admin-schemas.ts";

const cookieHeaders = z.object({ [sessionHeader]: z.literal("cookie") });
const sessionHeaders = cookieHeaders.extend({ [sessionIdHeader]: z.string() });
const expired = new Date(0).toISOString();
const errorBody = z.object({
	error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean(), details: z.unknown().optional() }),
});
const errors = {
	400: adminErrors[400],
	401: adminErrors[401],
	403: {
		description: "管理端企业登录未启用、来源不可信或账号缺少管理员 Group",
		content: { "application/json": { schema: errorBody } },
	},
	429: { description: "登录请求过于频繁", content: { "application/json": { schema: errorBody } } },
	502: { description: "暂时无法完成 Keycloak 登录", content: { "application/json": { schema: errorBody } } },
};

const getIdentityRoute = defineRoute({
	access: { kind: "admin", session: "restore" },
	method: "get",
	path: "/api/admin/identity",
	tags: ["admin"],
	request: { headers: sessionHeaders.partial() },
	responses: {
		200: {
			description: "当前管理身份。Cookie 会话另返回公开会话标识与到期时间",
			content: {
				"application/json": {
					schema: z.object({ data: z.union([AdminCookieSessionViewSchema, AdminIdentityViewSchema]) }),
				},
			},
		},
		401: adminErrors[401],
		403: adminErrors[403],
	},
});

const postOidcStartRoute = defineRoute({
	access: { kind: "public" },
	method: "post",
	path: "/api/admin/auth/oidc/start",
	tags: ["admin"],
	request: {
		headers: cookieHeaders,
		body: { required: true, content: { "application/json": { schema: OidcStartRequestSchema } } },
	},
	responses: {
		200: {
			description: "创建管理端登录交易并返回 Keycloak 授权地址和状态",
			content: { "application/json": { schema: z.object({ data: OidcStartViewSchema }) } },
		},
		...errors,
	},
});

const postOidcCompleteRoute = defineRoute({
	access: { kind: "public" },
	method: "post",
	path: "/api/admin/auth/oidc/complete",
	tags: ["admin"],
	request: {
		headers: cookieHeaders,
		body: { required: true, content: { "application/json": { schema: OidcCompleteRequestSchema } } },
	},
	responses: {
		200: {
			description: "签发管理端 HttpOnly Cookie 会话",
			content: { "application/json": { schema: z.object({ data: AdminCookieSessionViewSchema }) } },
		},
		...errors,
	},
});

const postOidcCancelRoute = defineRoute({
	access: { kind: "public" },
	method: "post",
	path: "/api/admin/auth/oidc/cancel",
	tags: ["admin"],
	request: {
		headers: cookieHeaders,
		body: {
			required: true,
			content: { "application/json": { schema: OidcCompleteRequestSchema.pick({ state: true }) } },
		},
	},
	responses: {
		204: { description: "丢弃相应的管理端登录交易和临时 Cookie" },
		400: errors[400],
		401: errors[401],
		403: errors[403],
	},
});

const postLogoutRoute = defineRoute({
	access: { kind: "admin", session: "logout" },
	method: "post",
	path: "/api/admin/auth/logout",
	tags: ["admin"],
	request: { headers: sessionHeaders },
	responses: {
		204: { description: "撤销当前管理端会话并清除 Cookie" },
		400: errors[400],
		401: errors[401],
		403: errors[403],
	},
});

const postActivityRoute = defineRoute({
	access: { kind: "admin" },
	method: "post",
	path: "/api/admin/auth/activity",
	tags: ["admin"],
	request: { headers: sessionHeaders },
	responses: {
		200: {
			description: "根据前台操作续期并返回管理员会话",
			content: { "application/json": { schema: z.object({ data: AdminCookieSessionViewSchema }) } },
		},
		400: errors[400],
		401: errors[401],
		403: errors[403],
		429: errors[429],
	},
});

@Controller()
export class AdminAuthController {
	constructor(
		@Inject(ConfidentialOidcService) private readonly oidc: ConfidentialOidcService,
		@Inject(AdminSessionService) private readonly sessions: AdminSessionService,
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
	) {}

	@KitRoute(getIdentityRoute)
	getIdentity(@KitInput() request: KitRequest<typeof getIdentityRoute>) {
		const session = request.adminSession;
		return request.json({
			data: session
				? { ...request.admin, session_id: session.sessionId, expires_at: session.expiresAt }
				: request.admin,
		});
	}

	@KitRoute(postOidcStartRoute)
	async postOidcStart(@KitInput() request: KitRequest<typeof postOidcStartRoute>) {
		const origin = requireOidcCookieOrigin(request);
		try {
			const flow = await this.oidc.start(origin, request.input.redirect_uri, "admin");
			setSessionCookie(request, this.config, flow.flowCookie, flow.expiresAt, flow.state, "admin");
			return request.json({ data: { authorization_url: flow.authorizationUrl, state: flow.state } });
		} catch (error) {
			if (error instanceof KitError && error.code === "rate_limited") {
				request.setHeader("Retry-After", String((error.details as { retry_after: number }).retry_after));
			}
			throw error;
		}
	}

	@KitRoute(postOidcCompleteRoute)
	async postOidcComplete(@KitInput() request: KitRequest<typeof postOidcCompleteRoute>) {
		const origin = requireOidcCookieOrigin(request);
		const { state } = request.input;
		try {
			const cookie = cookieToken(request, this.config, state, "admin");
			const issued = await this.oidc.completeAdmin(origin, cookie, request.input);
			setSessionCookie(request, this.config, issued.token, issued.absoluteExpiresAt, undefined, "admin");
			return request.json({ data: issued.view });
		} finally {
			setSessionCookie(request, this.config, "", expired, state, "admin");
		}
	}

	@KitRoute(postOidcCancelRoute)
	async postOidcCancel(@KitInput() request: KitRequest<typeof postOidcCancelRoute>) {
		const origin = requireOidcCookieOrigin(request);
		const { state } = request.input;
		await this.oidc.cancel(origin, cookieToken(request, this.config, state, "admin"), state, "admin");
		setSessionCookie(request, this.config, "", expired, state, "admin");
		return request.empty(204);
	}

	@KitRoute(postLogoutRoute)
	async postLogout(@KitInput() request: KitRequest<typeof postLogoutRoute>) {
		if (!request.adminSession) throw new KitError("unauthorized", "请使用管理员会话退出");
		await this.sessions.logout(request.adminSession);
		setSessionCookie(request, this.config, "", expired, undefined, "admin");
		return request.empty(204);
	}

	@KitRoute(postActivityRoute)
	async postActivity(@KitInput() request: KitRequest<typeof postActivityRoute>) {
		if (!request.adminSession) throw new KitError("unauthorized", "前台活动需要管理员 Cookie 会话");
		return request.json({ data: await this.sessions.activity(request.adminSession) });
	}
}
