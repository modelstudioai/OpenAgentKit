import { resolveApiBaseUrl } from "@openagentkit/sdk/config";
import {
	AdminAuthConfigSchema,
	type AdminCookieSessionView,
	AdminCookieSessionViewSchema,
	errorFromResponse,
	readLoginCapabilities,
} from "@openagentkit/sdk/protocol";
import { createKitClient } from "@openagentkit/sdk/providers/kit";
import { createRequest } from "@openagentkit/sdk/request";
import i18n from "i18next";
import { adminToken, bindAdminBackend, normalizeAdminBaseUrl } from "./auth.ts";

let request: ReturnType<typeof createRequest> | undefined;
let session: AdminCookieSessionView | null = null;
let expiration: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

export function getAdminSession() {
	return session;
}

export function subscribeAdminSession(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

async function refreshSession(path: string, init: RequestInit) {
	const client = request;
	const sessionId = session?.session_id;
	if (!client || !sessionId) return;
	try {
		const { data } = await client.json<{ data: unknown }>(path, init);
		const next = AdminCookieSessionViewSchema.parse(data);
		if (
			!init.signal?.aborted &&
			request === client &&
			session?.session_id === sessionId &&
			next.session_id === sessionId &&
			next.expires_at > session.expires_at
		) {
			setAdminSession(next);
		}
	} catch {
		// 请求失败不会续期。401 由共享 Request 处理，下一次前台活动可以重试。
	}
}

async function verifyExpiration(expected: AdminCookieSessionView) {
	if (session !== expected) return;
	await refreshSession("/api/admin/identity", { signal: AbortSignal.timeout(10_000) });
	if (session === expected) setAdminSession(null);
}

export function setAdminSession(next: AdminCookieSessionView | null) {
	clearTimeout(expiration);
	session = next;
	if (next) {
		const expires = Date.parse(next.expires_at);
		const schedule = () => {
			const remaining = expires - Date.now();
			if (remaining <= 0) void verifyExpiration(next);
			else expiration = setTimeout(schedule, Math.min(remaining, 2_147_483_647));
		};
		schedule();
	}
	for (const listener of listeners) listener();
}

export function watchAdminActivity() {
	const events = new AbortController();
	let lastActivity = -Infinity;
	let pending = false;
	const interact = (event: Event) => {
		if (!event.isTrusted || document.visibilityState !== "visible" || pending || Date.now() - lastActivity < 60_000)
			return;
		lastActivity = Date.now();
		pending = true;
		void refreshSession("/api/admin/auth/activity", {
			method: "POST",
			signal: AbortSignal.any([events.signal, AbortSignal.timeout(10_000)]),
		}).finally(() => {
			pending = false;
		});
	};
	for (const name of ["pointerdown", "keydown", "wheel"]) {
		window.addEventListener(name, interact, { signal: events.signal, passive: true });
	}
	return () => events.abort();
}

/**
 * 宿主注入 > ?api= > /api/config > 当前 origin。
 * 公开配置不携带管理员令牌；协议校验成功后才允许管理请求。
 */
export async function bootstrapAdmin(fetchImpl?: typeof fetch) {
	request = undefined;
	setAdminSession(null);
	bindAdminBackend(undefined);
	const explicit = new URLSearchParams(window.location.search).get("api") ?? undefined;
	const config = await createKitClient({
		baseUrl: normalizeAdminBaseUrl(resolveApiBaseUrl(explicit)),
		fetchImpl,
	}).config();
	if (config.adminAuth !== undefined) AdminAuthConfigSchema.parse(config.adminAuth);
	const baseUrl = normalizeAdminBaseUrl(resolveApiBaseUrl(explicit, config));
	readLoginCapabilities(config);
	const cookie = Boolean(config.login || config.adminAuth);
	bindAdminBackend(baseUrl, cookie);
	const send = fetchImpl ?? globalThis.fetch;
	const client = createRequest({
		baseUrl,
		fetchImpl: cookie
			? async (input, init) => {
					const sessionId = new Headers(init?.headers).get("x-kit-session-id");
					const response = await send(input, { ...init, credentials: "include" });
					if (response.status === 401 && request === client && sessionId === session?.session_id) setAdminSession(null);
					return response;
				}
			: fetchImpl,
		headers: (): HeadersInit => {
			if (cookie) {
				const headers = new Headers({ "x-kit-session": "cookie" });
				if (request === client && session) headers.set("x-kit-session-id", session.session_id);
				return headers;
			}
			const token = adminToken(baseUrl);
			return token ? { authorization: `Bearer ${token}` } : {};
		},
		mapHttpError: errorFromResponse,
	});
	request = client;
	return { baseUrl, config };
}

export function adminRequest() {
	if (!request) throw new Error(i18n.t("runtime.adminNotReady"));
	return request;
}
