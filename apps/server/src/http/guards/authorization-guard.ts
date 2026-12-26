import type { ServerResponse } from "node:http";
import type { CanActivate, ExecutionContext } from "@nestjs/common";
import { KitError } from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "../../config.ts";
import type { AdminSessionService } from "../../service/shared/admin-session.ts";
import type { MemberAuthService } from "../../service/shared/member-auth.ts";
import type { Metrics } from "../../utils/metrics.ts";
import { resolveAdminIdentity, resolveIdentity } from "../identity.ts";
import { cookieToken, sessionHeader, sessionIdHeader, sessionTransport } from "../member-cookie.ts";
import { getRequest, type KitRequest, readOnlyMethods } from "../request.ts";
import { type RouteAccess, routeContract } from "../routes.ts";

export interface KitAuthorizationDependencies {
	config: ServerConfig;
	memberAuth: MemberAuthService;
	adminSessions: AdminSessionService;
	metrics: Metrics;
}

async function authenticateAdmin(
	request: KitRequest,
	services: KitAuthorizationDependencies,
	access: Extract<RouteAccess, { kind: "admin" }>,
) {
	if (sessionTransport(request) !== "cookie") {
		if (cookieToken(request, services.config, undefined, "admin"))
			throw new KitError("invalid_request", "管理端 Cookie 不能与其他凭据混用");
		return resolveAdminIdentity(request, services.config);
	}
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

function checkWorkerCredentials(request: KitRequest, credential: "pair" | "device") {
	if (
		["origin", "sec-fetch-site", "cookie", sessionHeader, sessionIdHeader].some(
			(key) => request.header(key) !== undefined,
		)
	)
		throw new KitError("forbidden", "设备通道只允许独立 Worker 请求");
	if (credential === "pair") {
		if (request.header("authorization") !== undefined) throw new KitError("unauthorized", "配对只接受一次性邀请码");
	} else {
		// 在读取正文之前校验 Bearer 格式，撤销后的迟到结果由设备服务单独处理。
		void request.workerToken;
	}
}

export class KitAuthorizationGuard implements CanActivate {
	constructor(private readonly services: KitAuthorizationDependencies) {}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		const access = routeContract(context.getHandler())?.route.access;
		if (!access) throw new KitError("forbidden", "接口未声明访问权限");
		if (access.kind === "public") return true;

		const http = context.switchToHttp();
		const request = getRequest(http.getRequest());
		if (
			(access.kind === "worker" || (access.kind === "member" && access.requiresDeviceWorker)) &&
			!this.services.config.deviceWorker
		)
			throw new KitError("not_found", "路由不存在");
		if (access.kind === "worker") {
			checkWorkerCredentials(request, access.credential);
			return true;
		}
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
