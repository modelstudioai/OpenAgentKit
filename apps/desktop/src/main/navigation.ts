/** 主窗口导航和预览窗口的纯策略。企业登录必须留在发起窗口，外链只放行网页协议。 */

export type MainNavigationDecision = "allow" | "external" | "deny";
export type WindowOpenDecision = "preview" | "external" | "deny";

const OIDC_AUTH_PATH = "/protocol/openid-connect/auth";

function parseUrl(value: string): URL | null {
	try {
		return new URL(value);
	} catch {
		return null;
	}
}

/** http(s) 且不带账号密码，才能交给系统浏览器。 */
export function isWebUrl(value: string): boolean {
	const url = parseUrl(value);
	return url !== null && (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
}

function isOidcAuthorization(target: URL, appOrigin: string): boolean {
	if (!appOrigin || (target.protocol !== "http:" && target.protocol !== "https:")) return false;
	if (!target.pathname.endsWith(OIDC_AUTH_PATH)) return false;
	const redirect = target.searchParams.get("redirect_uri");
	if (!redirect) return false;
	return parseUrl(redirect)?.origin === appOrigin;
}

/**
 * 企业登录开始后，授权页及其上游身份源都留在原窗口，回跳到体验页后再恢复外链策略。
 * PKCE 和 state 只存在于发起登录的浏览上下文。
 */
export function createNavigationPolicy(appOrigin: () => string) {
	let oidcActive = false;
	return {
		/** 从授权页直接回到体验页时，结束这次企业登录，避免之后的网页继续留在窗口里。 */
		reset() {
			oidcActive = false;
		},
		/** HTTP 302 不经过 will-navigate。导航落到体验页后结束本轮授权。 */
		landed(url: string) {
			const origin = appOrigin();
			const current = parseUrl(url);
			if (origin && current?.origin === origin) oidcActive = false;
		},
		main(currentUrl: string, targetUrl: string): MainNavigationDecision {
			const target = parseUrl(targetUrl);
			if (!target) return "deny";
			const currentOrigin = parseUrl(currentUrl)?.origin ?? "";
			const origin = appOrigin();
			if (!currentOrigin || target.origin === currentOrigin) return "allow";
			if (origin && target.origin === origin) {
				oidcActive = false;
				return "allow";
			}
			if (isWebUrl(targetUrl) && (oidcActive || isOidcAuthorization(target, origin))) {
				oidcActive = true;
				return "allow";
			}
			if (isWebUrl(targetUrl)) return "external";
			return "deny";
		},
	};
}

/** `window.open("about:blank")` 是文件预览占位；普通网页去系统浏览器；其余协议拒绝。 */
export function decideWindowOpen(url: string): WindowOpenDecision {
	const target = parseUrl(url);
	if (target?.protocol === "about:" && target.pathname === "blank") return "preview";
	if (isWebUrl(url)) return "external";
	return "deny";
}

/** 员工端 workspace 的页面底色。授权页画布是深色图案，换页时空隙也用深色，避免露出窗口默认白底。 */
const WORKSPACE_BG = { light: "#ffffff", dark: "#1a1a1a" } as const;

export function windowSurface(appOrigin: string, url: string): "app" | "foreign" {
	const current = parseUrl(url);
	if (!current || (current.protocol !== "http:" && current.protocol !== "https:")) return "app";
	if (appOrigin && current.origin === appOrigin) return "app";
	return "foreign";
}

export function windowBackground(surface: "app" | "foreign", dark: boolean): string {
	if (surface === "foreign" || dark) return WORKSPACE_BG.dark;
	return WORKSPACE_BG.light;
}

/** 体验页以外的 http(s) 页面需要显式返回入口。授权页没有浏览器后退栏。 */
export function shouldOfferAppReturn(appOrigin: string, currentUrl: string): boolean {
	if (!appOrigin) return false;
	const current = parseUrl(currentUrl);
	if (!current || current.origin === appOrigin) return false;
	return current.protocol === "http:" || current.protocol === "https:";
}

export function isReturnShortcut(input: { type: string; key: string; meta?: boolean; alt?: boolean }): boolean {
	if (input.type !== "keyDown") return false;
	if (input.key === "BrowserBack") return true;
	return input.key === "ArrowLeft" && (input.meta === true || input.alt === true);
}

/**
 * 授权页没有体验页样式表，颜色和尺寸按员工端 workspace 外观写死。
 * 亮色对应 theme.css 的 surface / fg / border / radius-sm；暗色跟随系统，与体验页同一偏好。
 */
const WORKSPACE_BACK_STYLE = `
#kit-desktop-back {
	position: fixed;
	top: 16px;
	left: 16px;
	z-index: 2147483647;
	display: inline-flex;
	align-items: center;
	gap: 6px;
	min-height: 44px;
	padding: 10px 16px;
	border: 1px solid #e5e5e5;
	border-radius: 10px;
	background: #ffffff;
	color: #171717;
	box-shadow: 0 4px 20px rgb(23 23 23 / 6%), 0 1px 4px rgb(23 23 23 / 4%);
	font: 500 14px/1.25 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
	-webkit-font-smoothing: antialiased;
	cursor: pointer;
	transition: opacity 160ms cubic-bezier(0.22, 1, 0.36, 1);
}
#kit-desktop-back:hover { opacity: 0.9; }
#kit-desktop-back:focus-visible { outline: 2px solid #737373; outline-offset: 2px; }
#kit-desktop-back svg { width: 16px; height: 16px; flex: none; }
@media (prefers-color-scheme: dark) {
	#kit-desktop-back {
		border-color: #404040;
		background: #2b2b2b;
		color: #ededed;
		box-shadow: 0 4px 20px rgb(0 0 0 / 16%), 0 1px 4px rgb(0 0 0 / 12%);
	}
	#kit-desktop-back:focus-visible { outline-color: #c4c4c4; }
}
@media (prefers-reduced-motion: reduce) {
	#kit-desktop-back { transition: none; }
}
`.trim();

/** 注入到授权页的返回按钮。点击后整页回到体验页，而不是停在 Keycloak 的中间跳转。 */
export function returnToAppScript(appUrl: string): string {
	const target = JSON.stringify(appUrl);
	const style = JSON.stringify(WORKSPACE_BACK_STYLE);
	return `(() => {
		const id = "kit-desktop-back";
		if (document.getElementById(id)) return;
		const sheet = document.createElement("style");
		sheet.textContent = ${style};
		(document.head ?? document.documentElement).appendChild(sheet);
		const button = document.createElement("button");
		button.id = id;
		button.type = "button";
		button.setAttribute("aria-label", "返回上一页");
		const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
		icon.setAttribute("viewBox", "0 0 24 24");
		icon.setAttribute("aria-hidden", "true");
		icon.setAttribute("fill", "none");
		icon.setAttribute("stroke", "currentColor");
		icon.setAttribute("stroke-width", "1.5");
		icon.setAttribute("stroke-linecap", "round");
		icon.setAttribute("stroke-linejoin", "round");
		const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
		path.setAttribute("d", "M19 12H5M11 6 5 12l6 6");
		icon.appendChild(path);
		const label = document.createElement("span");
		label.textContent = "返回";
		button.append(icon, label);
		button.addEventListener("click", () => { location.assign(${target}); });
		(document.body ?? document.documentElement).appendChild(button);
	})()`;
}

/** 预览窗口只承接占位页和本次生成的 blob。 */
export function decidePreviewNavigation(url: string): "allow" | "deny" {
	const target = parseUrl(url);
	if (!target) return "deny";
	if (target.protocol === "blob:") return "allow";
	if (target.protocol === "about:" && target.pathname === "blank") return "allow";
	return "deny";
}
