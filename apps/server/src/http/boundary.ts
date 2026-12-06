import type { ServerResponse } from "node:http";
import {
	type ArgumentsHost,
	type CallHandler,
	type CanActivate,
	Catch,
	type ExceptionFilter,
	type ExecutionContext,
	HttpException,
	type INestApplication,
	type NestInterceptor,
} from "@nestjs/common";
import {
	isProtocolCompatible,
	KitError,
	PROTOCOL_VERSION_HEADER,
	RESOURCE_DRAFT_KEY_HEADER,
} from "@openagentkit/sdk/protocol";
import { mergeMap, of } from "rxjs";
import { redactSecrets, type ServerConfig } from "../config.ts";
import type { ResourceDraftService } from "../service/admin/resource-draft/resource-drafts.ts";
import type { AdminSessionService } from "../service/shared/admin-session.ts";
import type { MemberAuthService } from "../service/shared/member-auth.ts";
import type { Metrics } from "../utils/metrics.ts";
import type { RateLimiter } from "../utils/rate-limit.ts";
import { createOriginMatcher, DEFAULT_CORS_ORIGINS, type OriginMatcher } from "./cors.ts";
import { bindDraftResources, filterDraftResponse } from "./draft-boundary.ts";
import { resolveAdminIdentity, resolveIdentity } from "./identity.ts";
import { cookieToken, sessionHeader, sessionIdHeader, sessionTransport, trustedOrigin } from "./member-cookie.ts";
import { getRequest, type HttpRequest, KitRequest } from "./request.ts";
import { type RouteAccess, routeContract } from "./routes.ts";
import { InvalidInput, validateRequest } from "./validation.ts";

const readOnlyMethods = new Set(["GET", "HEAD", "OPTIONS"]);
const uploadPaths = new Set(["/api/kit/files", "/api/admin/debug/files", "/api/admin/branding/logo"]);
const draftUpload = /^\/api\/admin\/resource-drafts\/[^/]+\/resources\/(?:file|skill)-uploads$/;
const noStore =
	/^\/api\/(?:kit\/(?:auth\/|usage-limits$)|admin\/(?:auth\/|identity$|groups(?:\/|$)|members(?:\/|$)|templates(?:\/|$)|preset-packs(?:\/|$)|usage-limits\/))/;

interface HttpBoundaryDependencies {
	config: ServerConfig;
	memberAuth: MemberAuthService;
	adminSessions: AdminSessionService;
	resourceDrafts: ResourceDraftService;
	metrics: Metrics;
	limiter: RateLimiter;
}

function cors(request: KitRequest, config: ServerConfig, matchOrigin: OriginMatcher) {
	const allowed = trustedOrigin(request, config, matchOrigin);
	if (allowed) {
		request.setHeader("Access-Control-Allow-Origin", allowed);
		request.setHeader("Access-Control-Allow-Credentials", "true");
	}
	request.setHeader(
		"Vary",
		request.method === "OPTIONS" ? "Origin, Access-Control-Request-Headers" : "Origin, X-Kit-Session",
	);
	request.setHeader("Access-Control-Expose-Headers", "Content-Disposition,Retry-After");
	if (request.method !== "OPTIONS") return false;
	request.setHeader("Access-Control-Allow-Methods", "GET,HEAD,PUT,POST,DELETE,PATCH,QUERY");
	request.setHeader(
		"Access-Control-Allow-Headers",
		`content-type,authorization,${sessionHeader},${sessionIdHeader},${PROTOCOL_VERSION_HEADER},${RESOURCE_DRAFT_KEY_HEADER}`,
	);
	return true;
}

function checkSessionOrigin(request: KitRequest, config: ServerConfig, matchOrigin: OriginMatcher) {
	if (request.path.startsWith("/api/kit/") || request.path.startsWith("/api/admin/")) {
		const cookie = sessionTransport(request) === "cookie";
		if (cookie) request.setHeader("Cache-Control", "no-store");
		const origin = request.header("origin");
		if (
			(cookie && (origin !== undefined || !readOnlyMethods.has(request.method))) ||
			(origin !== undefined && request.path.startsWith("/api/kit/auth/") && !readOnlyMethods.has(request.method))
		) {
			if (!trustedOrigin(request, config, matchOrigin)) throw new KitError("forbidden", "会话请求需要可信来源");
		}
	}
}

async function authenticateAdmin(
	request: KitRequest,
	services: HttpBoundaryDependencies,
	access: Extract<RouteAccess, { kind: "admin" }>,
) {
	if (sessionTransport(request) !== "cookie") return resolveAdminIdentity(request, services.config);
	if (request.header("authorization") !== undefined)
		throw new KitError("invalid_request", "管理员 Cookie 请求不能同时携带 Authorization");
	const session = await services.adminSessions.resolve(
		cookieToken(request, services.config, undefined, "admin"),
		access.session === "logout" ? "logout" : "access",
	);
	const id = request.header(sessionIdHeader);
	const discovering = access.session === "restore" && request.method === "GET" && id === undefined;
	if (!discovering && id !== session.sessionId) throw new KitError("unauthorized", "管理员会话已变更，请重新登录");
	request.adminSession = session;
	return session.identity;
}

class KitAuthorizationGuard implements CanActivate {
	constructor(private readonly services: HttpBoundaryDependencies) {}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		const access = routeContract(context.getHandler())?.route.access;
		if (!access) throw new KitError("forbidden", "接口未声明访问权限");
		if (access.kind === "public") return true;

		const http = context.switchToHttp();
		const request = getRequest(http.getRequest());
		if (access.kind === "member") {
			request.identity = await resolveIdentity(request, this.services.config, this.services.memberAuth, access.session);
			return true;
		}

		const admin = await authenticateAdmin(request, this.services, access);
		request.admin = admin;
		request.identity = { subjectId: admin.subject, tier: admin.role };
		if (!readOnlyMethods.has(request.method)) {
			const response = http.getResponse<ServerResponse>();
			response.once("finish", () => {
				this.services.metrics.count("kit_admin_writes_total", { role: admin.role, status: response.statusCode });
			});
		}
		return true;
	}
}

async function enforcePolicy(request: KitRequest, services: HttpBoundaryDependencies) {
	if (!request.path.startsWith("/api/")) return;
	if (
		(request.path.startsWith("/api/kit/sessions/") || request.path.startsWith("/api/admin/debug/sessions/")) &&
		/\/(stream|messages|tool-approvals)$/.test(request.path) &&
		!isProtocolCompatible(request.header(PROTOCOL_VERSION_HEADER) ?? "")
	) {
		throw new KitError("conflict", "Kit 协议版本不兼容，请刷新或升级客户端");
	}
	const { config, limiter, metrics } = services;
	const upload = uploadPaths.has(request.path) || draftUpload.test(request.path);
	await request.readBody(upload ? config.uploadMaxBytes + 4096 : config.bodyLimitBytes);
	const subject = request.subjectId;
	if (!subject) return;
	const verdict = limiter.take(subject);
	if (verdict.ok) return;
	metrics.count("kit_rate_limited_total", { route: "/api/*" });
	request.setHeader("Retry-After", String(verdict.retryAfterSeconds));
	throw new KitError("rate_limited", `请求过于频繁，请 ${verdict.retryAfterSeconds}s 后重试`, { retryable: true });
}

function recordRequest(request: KitRequest, response: ServerResponse, services: HttpBoundaryDependencies) {
	response.once("finish", () => {
		const route = request.raw.route?.path ?? (request.path === "/openapi.json" ? request.path : "*");
		const status = response.statusCode;
		services.metrics.count("kit_http_requests_total", { route, method: request.method, status });
		if (status >= 400) services.metrics.count("kit_http_request_errors_total", { route, status });
	});
}

function sendError(error: unknown, response: ServerResponse) {
	if (response.headersSent) {
		response.end();
		return;
	}
	let failure: KitError;
	if (error instanceof InvalidInput) {
		response.writeHead(400, { "content-type": "application/json" });
		response.end(JSON.stringify({ success: false, error: error.error }));
		return;
	}
	if (error instanceof KitError) failure = error;
	else if (error instanceof HttpException && error.getStatus() === 404) {
		failure = new KitError("not_found", "路由不存在");
	} else {
		console.error("[kit-server]", redactSecrets(error instanceof Error ? error.message : String(error)));
		failure = new KitError("internal", "服务端内部错误");
	}
	const body = failure.toBody();
	body.error.message = redactSecrets(body.error.message);
	response.writeHead(failure.status, { "content-type": "application/json" });
	response.end(JSON.stringify(body));
}

@Catch()
class KitExceptionFilter implements ExceptionFilter {
	catch(error: unknown, host: ArgumentsHost) {
		sendError(error, host.switchToHttp().getResponse());
	}
}

class KitContractInterceptor implements NestInterceptor {
	constructor(private readonly services: HttpBoundaryDependencies) {}

	async intercept(context: ExecutionContext, next: CallHandler) {
		const contract = routeContract(context.getHandler());
		if (!contract) return next.handle();
		const http = context.switchToHttp();
		const request = getRequest(http.getRequest());
		await enforcePolicy(request, this.services);
		recordRequest(request, http.getResponse<ServerResponse>(), this.services);
		const published = await bindDraftResources(request, this.services.resourceDrafts);
		if (published) return of(published);
		await validateRequest(request, contract.route, contract.invalid);
		return next.handle().pipe(mergeMap((response: Response) => filterDraftResponse(request, response)));
	}
}

export function installHttpBoundary(app: INestApplication, services: HttpBoundaryDependencies, shutdown: AbortSignal) {
	const matchOrigin = createOriginMatcher(
		services.config.corsOrigins.length ? services.config.corsOrigins : DEFAULT_CORS_ORIGINS,
	);
	app.useGlobalFilters(new KitExceptionFilter());
	app.useGlobalGuards(new KitAuthorizationGuard(services));
	app.useGlobalInterceptors(new KitContractInterceptor(services));
	app.use((raw: HttpRequest, response: ServerResponse, next: () => void) => {
		const request = new KitRequest(raw, response, shutdown);
		try {
			if (cors(request, services.config, matchOrigin)) {
				response.writeHead(204).end();
				return;
			}
			checkSessionOrigin(request, services.config, matchOrigin);
			if (noStore.test(request.path)) request.setHeader("Cache-Control", "no-store");
			// Swagger 的 JSON 由 Express 注册，不经过 Nest 拦截器。
			if (request.path === "/openapi.json") recordRequest(request, response, services);
			next();
		} catch (error) {
			sendError(error, response);
		}
	});
}
