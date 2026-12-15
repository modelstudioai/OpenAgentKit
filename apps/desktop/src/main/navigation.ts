/** 仅在独立的登录窗口内建立授权跳转链。站点和企业身份源均来自已校验的入口。 */
export interface EnterpriseLogin {
	issuer: string;
	clientId: string;
}
export type NavigationDecision = "allow" | "external" | "deny";

function webUrl(value: string) {
	if (!URL.canParse(value)) return;
	const url = new URL(value);
	if (url.username || url.password || !["http:", "https:"].includes(url.protocol)) return;
	return url;
}

function secure(url: URL, dev: boolean) {
	return url.protocol === "https:" || (dev && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
}

export function parseEnterprise(input: unknown, dev: boolean): EnterpriseLogin | undefined {
	if (input == null) return;
	if (
		typeof input === "object" &&
		"issuer" in input &&
		"clientId" in input &&
		typeof input.issuer === "string" &&
		typeof input.clientId === "string" &&
		input.clientId &&
		input.clientId.length <= 512
	) {
		const url = webUrl(input.issuer);
		if (url && secure(url, dev) && !url.hash && !url.search && /\/realms\/[\w.-]+$/.test(url.pathname))
			return { issuer: url.href, clientId: input.clientId };
	}
	throw new Error("企业登录配置无效");
}

function authLink(url: URL) {
	return (
		url.pathname.endsWith("/protocol/openid-connect/auth") ||
		["request_uri", "redirect_uri", "code_challenge", "access_token", "id_token", "code", "state"].some(
			(k) => url.searchParams.has(k) || new URLSearchParams(url.hash.slice(1)).has(k),
		)
	);
}

export function decideWindowOpen(url: string) {
	if (url === "about:blank") return "preview";
	const target = webUrl(url);
	return target && !authLink(target) ? "external" : "deny";
}

export function decidePreviewNavigation(url: string, origin: string) {
	return url === "about:blank" || (url.startsWith("blob:") && URL.canParse(url) && new URL(url).origin === origin)
		? "allow"
		: "deny";
}

export function mainNavigation(url: string, origin: string, redirect: boolean): NavigationDecision {
	const target = webUrl(url);
	if (!target || authLink(target)) return "deny";
	if (target.origin === origin) return "allow";
	return redirect ? "deny" : "external";
}

function authorization(url: URL, origin: string, { issuer, clientId }: EnterpriseLogin) {
	const p = url.searchParams;
	if (url.hash || p.getAll("client_id").length !== 1 || p.get("client_id") !== clientId) return;
	// PAR 的授权参数已由服务端推送，URL 只有 client_id 与一次性引用。
	if (p.has("request_uri")) return p.size === 2 && p.get("request_uri")?.trim() ? { state: null, issuer } : undefined;
	if (p.getAll("redirect_uri").length !== 1 || p.get("redirect_uri") !== origin + "/") return;
	if (p.getAll("state").length !== 1 || !p.get("state") || p.get("response_type") !== "code") return;
	if (p.get("code_challenge_method") !== "S256" || !p.get("code_challenge")) return;
	return { state: p.get("state"), issuer };
}

function validCallback(url: URL, state: string | null, issuer: string) {
	if (url.pathname !== "/") return false;
	const callback = url.hash ? new URLSearchParams(url.hash.slice(1)) : url.searchParams;
	// 重定向事件的 fragment 可能只在最终文档可见。Web 和服务端仍须校验 state、PKCE 与 issuer。
	if (!callback.size) return true;
	if (callback.getAll("state").length !== 1 || !callback.get("state")) return false;
	if (state && callback.get("state") !== state) return false;
	if (callback.has("iss") && callback.get("iss") !== issuer) return false;
	const result = callback.has("error") ? "error" : "code";
	return (
		callback.has("code") !== callback.has("error") && callback.getAll(result).length === 1 && !!callback.get(result)
	);
}

export function loginPolicy(site: string, oidc: EnterpriseLogin | undefined, dev: boolean) {
	const origin = new URL(site).origin;
	const endpoint = oidc ? new URL(oidc.issuer + "/protocol/openid-connect/auth") : undefined;
	let active: { state: string | null; issuer: string } | undefined;
	return (value: string): boolean => {
		const url = webUrl(value);
		if (!url || !secure(url, dev)) return false;
		if (active) {
			if (url.origin !== origin) return true;
			if (!validCallback(url, active.state, active.issuer)) return false;
			active = undefined;
			return true;
		}
		if (oidc && url.origin === endpoint?.origin && url.pathname === endpoint.pathname) {
			active = authorization(url, origin, oidc);
			return !!active;
		}
		return url.origin === origin && !authLink(url);
	};
}
