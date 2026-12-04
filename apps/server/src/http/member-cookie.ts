import { createHash } from "node:crypto";
import { TLSSocket } from "node:tls";
import { KitError } from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "../config.ts";
import type { OriginMatcher } from "./cors.ts";
import type { KitRequest } from "./request.ts";

export const sessionHeader = "x-kit-session";
export const sessionIdHeader = "x-kit-session-id";
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
type CookieScope = "member" | "admin";

export function sessionTransport(request: KitRequest) {
	const header = request.header(sessionHeader);
	if (header === undefined) return "bearer";
	if (header !== "cookie") throw new KitError("invalid_request", "无法识别的会话传输方式");
	return "cookie";
}

export function requireOidcCookieOrigin(request: KitRequest) {
	const origin = request.header("origin");
	if (!origin || sessionTransport(request) !== "cookie" || request.header("authorization") !== undefined)
		throw new KitError("forbidden", "机密客户端登录需要来自网页的 Cookie 请求");
	return origin;
}

function publicAddress(request: KitRequest, config: ServerConfig) {
	const host = request.header("host");
	if (!host || /[\\/@?#\s]/.test(host)) throw new KitError("invalid_request", "请求 Host 无效");
	const encrypted = request.raw.socket instanceof TLSSocket && request.raw.socket.encrypted;
	const address = new URL(`${encrypted ? "https" : "http"}://${host}`);
	if (!loopbackHosts.has(address.hostname)) address.protocol = "https:";
	return config.publicBaseUrl ? new URL(config.publicBaseUrl, address) : address;
}

export function trustedOrigin(request: KitRequest, config: ServerConfig, match: OriginMatcher) {
	const origin = request.header("origin");
	if (!origin || origin === "null") return undefined;
	const address = publicAddress(request, config);
	if (address.origin === origin) return origin;
	const preflightHeaders = request
		.header("access-control-request-headers")
		?.toLowerCase()
		.split(",")
		.map((name) => name.trim());
	const browserSession = request.header(sessionHeader) !== undefined || preflightHeaders?.includes(sessionHeader);
	// 默认回环端口通配只为本机开发会话服务。公开实例的跨源 Cookie 需显式登记网页来源。
	if (browserSession && !config.corsOrigins.length && !loopbackHosts.has(address.hostname)) return undefined;
	return match(origin);
}

function cookieScope(request: KitRequest, config: ServerConfig, state: string | undefined, scope: CookieScope) {
	const address = publicAddress(request, config);
	const path = `${address.pathname.replace(/\/+$/, "")}/api/${scope === "admin" ? "admin" : "kit"}`;
	const key = createHash("sha256")
		.update(address.host + path)
		.digest("hex")
		.slice(0, 16);
	const sessionName =
		scope === "admin"
			? config.sessionCookie.name
				? `${config.sessionCookie.name}_admin`
				: `kit_admin_session_${key}`
			: (config.sessionCookie.name ?? `kit_session_${key}`);
	// 各标签页的登录交易分别命名。旧回调或取消响应只会清除自己发起的交易。
	const name =
		state === undefined
			? sessionName
			: `${sessionName}_oidc_${createHash("sha256").update(state).digest("hex").slice(0, 24)}`;
	const cookiePath = state === undefined ? path : `${path}/auth/oidc`;
	const loopback = loopbackHosts.has(address.hostname);
	const secure = config.sessionCookie.sameSite === "None" || address.protocol === "https:" || !loopback;
	const attributes = `Path=${cookiePath}; HttpOnly; SameSite=${config.sessionCookie.sameSite}${secure ? "; Secure" : ""}`;
	return { name, attributes };
}

export function cookieToken(request: KitRequest, config: ServerConfig, state?: string, scope: CookieScope = "member") {
	const { name } = cookieScope(request, config, state, scope);
	const prefix = `${name}=`;
	const matching = (request.header("cookie") ?? "")
		.split(";")
		.map((entry) => entry.trim())
		.filter((entry) => entry.startsWith(prefix));
	if (matching.length > 1) throw new KitError("unauthorized", "会话 Cookie 冲突，请重新登录");
	return matching[0]?.slice(prefix.length);
}

export function setSessionCookie(
	request: KitRequest,
	config: ServerConfig,
	token: string,
	expiresAt: string,
	state?: string,
	scope: CookieScope = "member",
) {
	const { name, attributes } = cookieScope(request, config, state, scope);
	request.appendCookie(`${name}=${token}; ${attributes}; Expires=${new Date(expiresAt).toUTCString()}`);
}
