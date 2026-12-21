import { Controller, Inject } from "@nestjs/common";
import {
	ConfidentialOidcOnboardingRequestSchema,
	CookieMemberAuthViewSchema,
	KitError,
	MemberAuthViewSchema,
	MemberLoginRequestSchema,
	MemberOidcOnboardingRequestSchema,
	MemberPasswordUpdateRequestSchema,
	MemberRegistrationRequestSchema,
	OidcCompleteRequestSchema,
	OidcCompleteViewSchema,
	OidcExchangeRequestSchema,
	OidcStartRequestSchema,
	OidcStartViewSchema,
} from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "../../config.ts";
import { resolveIdentity } from "../../http/identity.ts";
import {
	cookieToken,
	requireOidcCookieOrigin,
	sessionHeader,
	sessionIdHeader,
	sessionTransport,
	setSessionCookie,
} from "../../http/member-cookie.ts";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { ConfidentialOidcService } from "../../service/shared/confidential-oidc.ts";
import { MemberAuthService } from "../../service/shared/member-auth.ts";
import { OidcAuthService } from "../../service/shared/oidc-auth.ts";
import { memberCookieSessionId } from "../../utils/identity-types.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";

const errorBody = z
	.object({
		error: z.object({
			code: z.string(),
			message: z.string(),
			message_key: z.string().optional(),
			message_params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
			retryable: z.boolean(),
			details: z.unknown().optional(),
		}),
	})
	.openapi("MemberAuthError");
const conflict = { description: "用户名或企业身份已被占用", content: { "application/json": { schema: errorBody } } };
const errors = {
	400: { description: "登录参数无效", content: { "application/json": { schema: errorBody } } },
	401: { description: "用户名或密码错误，或登录已失效", content: { "application/json": { schema: errorBody } } },
	403: {
		description: "企业账号需要完成首次登录或由管理员绑定",
		content: { "application/json": { schema: errorBody } },
	},
	429: { description: "登录尝试过于频繁", content: { "application/json": { schema: errorBody } } },
	502: { description: "暂时无法验证企业登录", content: { "application/json": { schema: errorBody } } },
};

const transportHeaders = z.object({ [sessionHeader]: z.literal("cookie") });
const sessionHeaders = transportHeaders.extend({ [sessionIdHeader]: z.string().optional() });
const cookieHeaders = z.object({ [sessionHeader]: z.literal("cookie") });

const postOidcStartRoute = defineRoute({
	access: { kind: "public" },
	method: "post",
	path: "/api/kit/auth/oidc/start",
	tags: ["kit"],
	request: {
		headers: cookieHeaders.extend({ "x-kit-auth-source": z.string().optional() }),
		body: { required: true, content: { "application/json": { schema: OidcStartRequestSchema } } },
	},
	responses: {
		200: {
			description: "创建浏览器登录交易并返回 Keycloak 授权地址和状态",
			content: { "application/json": { schema: z.object({ data: OidcStartViewSchema }) } },
		},
		...errors,
	},
});

const postOidcCompleteRoute = defineRoute({
	access: { kind: "public" },
	method: "post",
	path: "/api/kit/auth/oidc/complete",
	tags: ["kit"],
	request: {
		headers: cookieHeaders.extend({ "x-kit-auth-source": z.string().optional() }),
		body: { required: true, content: { "application/json": { schema: OidcCompleteRequestSchema } } },
	},
	responses: {
		200: {
			description: "签发 Kit 会话 Cookie 或等待完成首次绑定",
			content: { "application/json": { schema: z.object({ data: OidcCompleteViewSchema }) } },
		},
		...errors,
		409: conflict,
	},
});

const postOidcCancelRoute = defineRoute({
	access: { kind: "public" },
	method: "post",
	path: "/api/kit/auth/oidc/cancel",
	tags: ["kit"],
	request: {
		headers: cookieHeaders.extend({ "x-kit-auth-source": z.string().optional() }),
		body: {
			required: true,
			content: { "application/json": { schema: OidcCompleteRequestSchema.pick({ state: true }) } },
		},
	},
	responses: {
		204: { description: "丢弃该浏览器的登录交易和对应的临时 Cookie" },
		...errors,
	},
});

const postAuthRegisterRoute = defineRoute({
	access: { kind: "public" },
	method: "post",
	path: "/api/kit/auth/register",
	tags: ["kit"],
	request: {
		headers: cookieHeaders,
		body: { required: true, content: { "application/json": { schema: MemberRegistrationRequestSchema } } },
	},
	responses: {
		204: { description: "已创建本地员工，须另行登录" },
		400: { ...errors[400], description: "注册参数无效" },
		403: { ...errors[403], description: "员工注册未开放或请求来源不可信" },
		409: { ...conflict, description: "用户名已被占用" },
		429: errors[429],
	},
});

const postAuthLoginRoute = defineRoute({
	access: { kind: "public" },
	method: "post",
	path: "/api/kit/auth/login",
	tags: ["kit"],
	request: {
		headers: transportHeaders,
		body: { required: true, content: { "application/json": { schema: MemberLoginRequestSchema.strict() } } },
	},
	responses: {
		200: {
			description: "通过 HttpOnly Cookie 签发 Kit 成员会话，响应体只返回公开会话信息",
			content: {
				"application/json": {
					schema: z.object({ data: CookieMemberAuthViewSchema }),
				},
			},
		},
		...errors,
	},
});

const postOidcExchangeRoute = defineRoute({
	access: { kind: "public" },
	method: "post",
	path: "/api/kit/auth/oidc/exchange",
	description: "使用 Authorization: Bearer 携带已验证的 Keycloak access token。成功兑换后同一令牌不能再次签发会话。",
	tags: ["kit"],
	request: {
		headers: transportHeaders.extend({ "x-kit-auth-source": z.string().optional() }),
		body: { required: false, content: { "application/json": { schema: OidcExchangeRequestSchema } } },
	},
	responses: { ...postAuthLoginRoute.responses, 409: conflict },
});

const postPasswordRoute = defineRoute({
	access: { kind: "member" },
	method: "post",
	path: "/api/kit/auth/password",
	tags: ["kit"],
	request: {
		headers: cookieHeaders.extend({ [sessionIdHeader]: z.string() }),
		body: { required: true, content: { "application/json": { schema: MemberPasswordUpdateRequestSchema } } },
	},
	responses: {
		200: {
			description: "更新密码并换发当前员工会话",
			content: { "application/json": { schema: z.object({ data: CookieMemberAuthViewSchema }) } },
		},
		...errors,
		409: conflict,
	},
});

const getAuthMeRoute = defineRoute({
	access: { kind: "member", session: "restore" },
	method: "get",
	path: "/api/kit/auth/me",
	tags: ["kit"],
	request: { headers: sessionHeaders },
	responses: {
		200: {
			description: "当前有效身份；成员登录与 OIDC 登录返回已关联的本地成员资料",
			content: { "application/json": { schema: z.object({ data: MemberAuthViewSchema }) } },
		},
		...errors,
	},
});

const postActivityRoute = defineRoute({
	access: { kind: "member", session: "activity" },
	method: "post",
	path: "/api/kit/auth/activity",
	tags: ["kit"],
	request: { headers: sessionHeaders },
	responses: {
		200: {
			description: "报告当前成员的活动，返回服务端确认的会话到期时间",
			content: { "application/json": { schema: z.object({ data: MemberAuthViewSchema }) } },
		},
		...errors,
	},
});

const postOidcOnboardingRoute = defineRoute({
	access: { kind: "public" },
	method: "post",
	path: "/api/kit/auth/oidc/onboarding",
	tags: ["kit"],
	request: {
		headers: transportHeaders.extend({ "x-kit-auth-source": z.string().optional() }),
		body: {
			required: true,
			content: {
				"application/json": {
					schema: z.union([ConfidentialOidcOnboardingRequestSchema, MemberOidcOnboardingRequestSchema]),
				},
			},
		},
	},
	responses: {
		200: {
			description: "企业账号已绑定；浏览器交易同时签发 Kit 会话 Cookie 并返回公开会话标识",
			content: {
				"application/json": { schema: z.object({ data: z.union([CookieMemberAuthViewSchema, MemberAuthViewSchema]) }) },
			},
		},
		...errors,
		409: conflict,
	},
});

function reportLoginLimit(request: { setHeader(name: string, value: string): void }, error: unknown): never {
	if (error instanceof KitError && error.code === "rate_limited") {
		request.setHeader("Retry-After", String((error.details as { retry_after: number }).retry_after));
	}
	throw error;
}

function invalidOidcRequest(): never {
	throw new KitError("invalid_request", "企业登录请求参数无效");
}

const postAuthLogoutRoute = defineRoute({
	access: { kind: "public" },
	method: "post",
	path: "/api/kit/auth/logout",
	tags: ["kit"],
	request: { headers: sessionHeaders },
	responses: {
		204: { description: "当前 Kit 会话已退出。Cookie 模式清除当前浏览器凭据，重复退出仍成功" },
		401: errors[401],
		403: errors[403],
	},
});

@Controller()
export class MemberAuthController {
	constructor(
		@Inject(MemberAuthService) private readonly memberAuth: MemberAuthService,
		@Inject(OidcAuthService) private readonly oidcAuth: OidcAuthService,
		@Inject(ConfidentialOidcService) private readonly confidentialOidc: ConfidentialOidcService,
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
	) {}

	private sessionResponse(request: KitRequest, issued: Awaited<ReturnType<MemberAuthService["login"]>>) {
		setSessionCookie(request, this.config, issued.sessionToken, issued.absoluteExpiresAt);
		return request.json({ data: issued.view });
	}

	private requireCookie(request: KitRequest) {
		if (sessionTransport(request) !== "cookie" || !request.header("origin"))
			throw new KitError("forbidden", "需要可信网页的 Cookie 请求");
	}

	private oidcClient() {
		const oidc = this.oidcAuth.client;
		if (!oidc) throw new KitError("forbidden", "当前部署未启用企业登录");
		return oidc;
	}

	private enterpriseToken(request: KitRequest) {
		if (this.oidcClient().clientType === "confidential")
			throw new KitError("forbidden", "机密客户端须通过服务端授权码流程登录");
		const authorization = request.header("authorization");
		if (!authorization?.startsWith("Bearer ")) throw new KitError("unauthorized", "请先完成企业登录");
		return authorization.slice(7);
	}

	private async linkSession(request: KitRequest, id?: string) {
		if (id === undefined) return;
		if (!this.config.passwordLogin) throw new KitError("forbidden", "当前部署已关闭员工密码登录");
		const token = cookieToken(request, this.config);
		if (sessionTransport(request) !== "cookie" || !token || memberCookieSessionId(token) !== id)
			throw new KitError("unauthorized", "当前浏览器会话已变更");
		const { session } = await this.memberAuth.resolve(token, {
			transport: "cookie",
			passwordLogin: true,
			oidcIssuer: this.oidcClient().issuer,
		});
		return session;
	}

	@KitRoute(postPasswordRoute, () => {
		throw new KitError("invalid_request", "密码参数无效");
	})
	async postPassword(@KitInput() request: KitRequest<typeof postPasswordRoute>) {
		if (sessionTransport(request) !== "cookie" || !request.memberSession)
			throw new KitError("unauthorized", "需要当前浏览器会话");
		try {
			return this.sessionResponse(request, await this.memberAuth.updatePassword(request.memberSession, request.input));
		} catch (error) {
			return reportLoginLimit(request, error);
		}
	}

	private confidentialOrigin(request: KitRequest): string {
		if (this.oidcClient().clientType !== "confidential")
			throw new KitError("forbidden", "当前部署未启用机密客户端登录");
		return requireOidcCookieOrigin(request);
	}

	private clearFlowCookie(request: KitRequest, state: string) {
		setSessionCookie(request, this.config, "", new Date(0).toISOString(), state);
	}

	@KitRoute(postOidcStartRoute, invalidOidcRequest)
	async postOidcStart(@KitInput() request: KitRequest<typeof postOidcStartRoute>) {
		return this.oidcAuth.withSource("member", request.header("x-kit-auth-source"), async () => {
			const origin = this.confidentialOrigin(request);
			try {
				const started = await this.confidentialOidc.start(origin, request.input.redirect_uri);
				setSessionCookie(request, this.config, started.flowCookie, started.expiresAt, started.state);
				return request.json({ data: { authorization_url: started.authorizationUrl, state: started.state } });
			} catch (error) {
				return reportLoginLimit(request, error);
			}
		});
	}

	@KitRoute(postOidcCompleteRoute, invalidOidcRequest)
	async postOidcComplete(@KitInput() request: KitRequest<typeof postOidcCompleteRoute>) {
		return this.oidcAuth.withSource("member", request.header("x-kit-auth-source"), async () => {
			const origin = this.confidentialOrigin(request);
			const state = request.input.state;
			const cookie = cookieToken(request, this.config, state);
			if (!cookie) throw new KitError("unauthorized", "企业登录请求已失效，请重新登录");
			const link = await this.linkSession(request, request.input.link_session_id);
			const result = await this.confidentialOidc.complete(origin, cookie, request.input, link);
			if (link) this.memberAuth.closeStreams([link.token_hash]);
			if (result.status === "onboarding") {
				setSessionCookie(request, this.config, cookie, result.expiresAt, state);
				return request.json({ data: { status: "onboarding", expires_at: result.expiresAt, profile: result.profile } });
			}
			this.clearFlowCookie(request, state);
			setSessionCookie(request, this.config, result.session.sessionToken, result.session.absoluteExpiresAt);
			return request.json({ data: { status: "authenticated", session: result.session.view } });
		});
	}

	@KitRoute(postOidcCancelRoute, invalidOidcRequest)
	async postOidcCancel(@KitInput() request: KitRequest<typeof postOidcCancelRoute>) {
		return this.oidcAuth.withSource("member", request.header("x-kit-auth-source"), async () => {
			this.oidcClient();
			const origin = requireOidcCookieOrigin(request);
			const state = request.input.state;
			await this.confidentialOidc.cancel(origin, cookieToken(request, this.config, state), state);
			this.clearFlowCookie(request, state);
			return request.empty(204);
		});
	}

	/** 仅受信任的员工页面可自助创建本地员工，不设置或替换当前会话。 */
	@KitRoute(postAuthRegisterRoute, (result) => {
		if (!result.success) throw new KitError("invalid_request", "请检查用户名、密码和确认密码");
		return undefined;
	})
	async postAuthRegister(@KitInput() request: KitRequest<typeof postAuthRegisterRoute>) {
		if (request.header("authorization") !== undefined)
			throw new KitError("invalid_request", "注册不接受 Authorization");
		try {
			await this.memberAuth.register(request.input, request.raw.socket.remoteAddress ?? "unknown");
			return request.empty(204);
		} catch (error) {
			return reportLoginLimit(request, error);
		}
	}

	/**
	 * 验证本地成员账密并签发可撤销的 Kit 会话。
	 *
	 * @param request - 请求体包含 `username` 和 `password`。须通过 X-Kit-Session 指定 cookie。
	 * @return 200，浏览器通过 Set-Cookie 接收凭据，响应体返回成员身份、session_id 和有效期。
	 */
	@KitRoute(postAuthLoginRoute, (result) => {
		if (!result.success) throw new KitError("invalid_request", "请输入有效的用户名和密码");
		return undefined;
	})
	async postAuthLogin(@KitInput() request: KitRequest<typeof postAuthLoginRoute>) {
		if (!this.config.passwordLogin) throw new KitError("forbidden", "当前部署已关闭员工密码登录");
		this.requireCookie(request);
		if (request.header("authorization") !== undefined)
			throw new KitError("invalid_request", "密码登录不能同时携带 Authorization");
		try {
			return this.sessionResponse(request, await this.memberAuth.login(request.input, "cookie"));
		} catch (error) {
			return reportLoginLimit(request, error);
		}
	}

	/** 校验已绑定的企业身份，将一次性企业登录凭据兑换为 Kit 成员会话。 */
	@KitRoute(postOidcExchangeRoute)
	async postOidcExchange(@KitInput() request: KitRequest<typeof postOidcExchangeRoute>) {
		return this.oidcAuth.withSource("member", request.header("x-kit-auth-source"), async () => {
			this.requireCookie(request);
			const token = this.enterpriseToken(request);
			const link = await this.linkSession(request, request.input.link_session_id);
			const origin = request.header("origin");
			if (!origin) throw new KitError("forbidden", "需要可信网页来源");
			try {
				const result = await this.confidentialOidc.exchangePublic(origin, token, link);
				if (result.status === "authenticated") {
					if (link) this.memberAuth.closeStreams([link.token_hash]);
					return this.sessionResponse(request, result.session);
				}
				setSessionCookie(request, this.config, result.flowCookie, result.expiresAt, result.state);
				throw new KitError("forbidden", "请先完成企业账号首次登录", {
					details: {
						reason: "oidc_onboarding_required",
						profile: result.profile,
						state: result.state,
						expires_at: result.expiresAt,
					},
				});
			} catch (error) {
				return reportLoginLimit(request, error);
			}
		});
	}

	/**
	 * 完成企业账号首次登录，直接进入、关联已有成员或兼容旧版带密码建号。
	 * @param request - 浏览器临时交易或 Keycloak Bearer 令牌和员工选择的操作。
	 * @return 200，浏览器签发会话，Bearer 返回绑定后的成员身份供后续兑换。
	 */
	@KitRoute(postOidcOnboardingRoute, (result) => {
		if (!result.success) throw new KitError("invalid_request", "首次登录参数无效");
		return undefined;
	})
	async postOidcOnboarding(@KitInput() request: KitRequest<typeof postOidcOnboardingRoute>) {
		return this.oidcAuth.withSource("member", request.header("x-kit-auth-source"), async () => {
			this.requireCookie(request);
			try {
				if ("state" in request.input) {
					this.oidcClient();
					const origin = requireOidcCookieOrigin(request);
					const { state, ...input } = request.input;
					const session = await this.confidentialOidc.onboard(
						origin,
						cookieToken(request, this.config, state),
						input,
						state,
					);
					this.clearFlowCookie(request, state);
					return this.sessionResponse(request, session);
				}

				return request.json({ data: await this.oidcAuth.onboard(this.enterpriseToken(request), request.input) }, 200);
			} catch (error) {
				return reportLoginLimit(request, error);
			}
		});
	}

	/**
	 * 读取当前令牌对应的身份，以及可用的成员资料和到期时间。
	 *
	 * @param request - 使用当前 Kit 会话的 Cookie。首次恢复 Cookie 会话可省略会话标识。
	 * @return 200，返回当前身份及可用的成员资料和有效期。Cookie 模式同时返回公开会话标识。
	 */
	@KitRoute(getAuthMeRoute)
	async getAuthMe(@KitInput() request: KitRequest<typeof getAuthMeRoute>) {
		if (!request.memberAuthView) throw new KitError("unauthorized", "需要有效的 Kit 成员会话");
		return request.json({ data: request.memberAuthView });
	}

	/** 仅当前已认证的成员会话可记录用户活动。 */
	@KitRoute(postActivityRoute)
	async postActivity(@KitInput() request: KitRequest<typeof postActivityRoute>) {
		if (!request.memberAuthView) throw new KitError("unauthorized", "需要有效的 Kit 成员会话");
		return request.json({ data: request.memberAuthView });
	}

	/**
	 * 撤销当前员工访问令牌，并关闭使用该令牌的 SSE 订阅。
	 *
	 * @param request - 携带 Cookie 及与之匹配的 X-Kit-Session-Id。
	 * @return 204，撤销本次 Kit 会话并关闭对应订阅，浏览器同时清理 Cookie。
	 */
	@KitRoute(postAuthLogoutRoute)
	async postAuthLogout(@KitInput() request: KitRequest<typeof postAuthLogoutRoute>) {
		this.requireCookie(request);
		const expected = request.header(sessionIdHeader);
		if (!expected || request.header("authorization")) throw new KitError("unauthorized", "需要当前浏览器会话标识");
		const token = cookieToken(request, this.config);
		if (token) {
			if (expected !== memberCookieSessionId(token)) throw new KitError("unauthorized", "当前浏览器会话已变更");
			await this.logoutIfActive(request, token);
			setSessionCookie(request, this.config, "", new Date(0).toISOString());
		}
		return request.empty(204);
	}

	private async logoutIfActive(request: KitRequest, token: string) {
		try {
			await resolveIdentity(request, this.config, this.memberAuth);
			await this.memberAuth.logout(token);
		} catch (error) {
			if (!(error instanceof KitError && error.status === 401)) throw error;
		}
	}
}
