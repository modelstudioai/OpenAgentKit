/** 仅在独立的登录窗口内建立授权跳转链。站点和企业身份源均来自已校验的入口。 */
export interface EnterpriseLogin {
	issuer: string;
	id?: string;
	authorizationEndpoint?: string;
	clientId: string;
	clientType?: "public" | "confidential";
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

function extension(input: object, issuer: URL, dev: boolean) {
	const id = "id" in input ? input.id : undefined;
	if (id !== undefined && (typeof id !== "string" || !/^[a-z][a-z0-9_-]{0,47}$/.test(id)))
		throw new Error("登录标识无效");
	const endpoint = "authorizationEndpoint" in input ? input.authorizationEndpoint : undefined;
	if (endpoint === undefined) {
		if (!/\/realms\/[\w.-]+$/.test(issuer.pathname)) throw new Error("无效的登录地址");
		return { id };
	}
	const url = typeof endpoint === "string" ? webUrl(endpoint) : undefined;
	if (!id || !url || url.origin !== issuer.origin || !secure(url, dev) || url.search || url.hash)
		throw new Error("无效的扩展地址");
	return { id, authorizationEndpoint: url.href };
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
		const clientType = "clientType" in input ? input.clientType : undefined;
		if (clientType !== undefined && clientType !== "public" && clientType !== "confidential")
			throw new Error("无效的客户端类型");
		if (url && url.href === input.issuer && secure(url, dev) && !url.hash && !url.search)
			return {
				...extension(input, url, dev),
				issuer: url.href,
				clientId: input.clientId,
				...(clientType ? { clientType } : {}),
			};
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
	if (["response_type", "code_challenge_method", "code_challenge"].some((key) => p.getAll(key).length !== 1)) return;
	if (p.get("code_challenge_method") !== "S256" || !p.get("code_challenge")) return;
	return { state: p.get("state"), issuer };
}

function checkedAuthorization(url: URL, origin: string, oidc: EnterpriseLogin, bound?: string) {
	const request = authorization(url, origin, oidc);
	if (!request || (bound && request.state && request.state !== bound)) return;
	if (!request.state && oidc.clientType === "public") return;
	if (
		bound &&
		request.state &&
		(!url.searchParams.get("nonce") ||
			url.searchParams.getAll("nonce").length !== 1 ||
			url.searchParams.getAll("response_mode").length !== 1 ||
			url.searchParams.get("response_mode") !== "fragment")
	)
		return;

	return request;
}
function validCallback(url: URL, state: string | null, issuer: string) {
	if (url.pathname !== "/" || (url.hash && url.search)) return false;
	const callback = url.hash ? new URLSearchParams(url.hash.slice(1)) : url.searchParams;
	// 重定向事件的 fragment 可能只在最终文档可见。Web 和服务端仍须校验 state、PKCE 与 issuer。
	if (!callback.size) return true;
	if (callback.getAll("state").length !== 1 || !callback.get("state")) return false;
	if (state && callback.get("state") !== state) return false;
	if (
		callback.has("access_token") ||
		callback.has("id_token") ||
		callback.getAll("iss").length > 1 ||
		(callback.has("iss") && callback.get("iss") !== issuer)
	)
		return false;
	const result = callback.has("error") ? "error" : "code";
	return (
		callback.has("code") !== callback.has("error") && callback.getAll(result).length === 1 && !!callback.get(result)
	);
}

export function loginPolicy(site: string, oidc: EnterpriseLogin | undefined, dev: boolean) {
	const origin = new URL(site).origin;
	const endpoint = oidc
		? new URL(oidc.authorizationEndpoint ?? oidc.issuer + "/protocol/openid-connect/auth")
		: undefined;
	let active: { state: string | null; issuer: string } | undefined;
	let bound: string | undefined;
	let completed = false;
	let arrived = false;
	let started = false;
	function handshake(value: string) {
		if (!oidc || completed) return false;
		const url = webUrl(value);
		if (!url || url.origin !== origin) return false;
		if (!started) {
			const initial = new URL(site);
			initial.searchParams.set("desktop-sso", "1");
			if (url.href !== initial.href) return false;
			started = true;
			return true;
		}
		if (!arrived || !active || !url.hash || !validCallback(url, active.state, active.issuer)) return false;
		completed = new URLSearchParams(url.hash.slice(1)).has("code");
		active = undefined;
		return true;
	}
	function begin(url: URL) {
		if (!oidc || url.origin !== endpoint?.origin || url.pathname !== endpoint.pathname) return false;
		const request = checkedAuthorization(url, origin, oidc, bound);
		if (!request || (oidc.id && !bound)) return false;
		active = { issuer: request.issuer, state: bound ?? request.state };
		return true;
	}
	function allow(value: string): boolean {
		if (completed || arrived) return false;
		const url = webUrl(value);
		if (!url || !secure(url, dev)) return false;
		if (active) {
			// 首跳已锁定后允许原有 HTTPS MFA 链，外站始终没有桌面桥。
			if (url.origin !== origin) return true;
			if (!validCallback(url, active.state, active.issuer)) return false;
			arrived = true;
			return true;
		}
		return begin(url);
	}
	return Object.assign(allow, {
		handshake,
		completed: () => completed,
		bind(state: unknown) {
			if (
				!started ||
				bound ||
				active ||
				completed ||
				typeof state !== "string" ||
				!/^[a-zA-Z0-9._~-]{1,256}$/.test(state)
			)
				return false;
			bound = state;
			return true;
		},
	});
}
