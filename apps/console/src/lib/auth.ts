import i18n from "i18next";

const LEGACY_TOKEN_KEY = "kit_admin_token";
let activeBaseUrl: string | undefined;

/** 请求和凭据使用同一个规范地址，路径前缀也属于后端身份。 */
export function normalizeAdminBaseUrl(value: string): string {
	const url = new URL(value, window.location.origin);
	if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash)
		throw new Error(i18n.t("runtime.invalidBaseUrl"));
	return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

const tokenKey = (baseUrl: string) => `${LEGACY_TOKEN_KEY}:${baseUrl}`;

/** 只有公开配置完成后才能绑定；初始化或失败时传 undefined 清除绑定。 */
export function bindAdminBackend(baseUrl: string | undefined) {
	activeBaseUrl = undefined;
	if (!baseUrl) return;
	const target = normalizeAdminBaseUrl(baseUrl);
	try {
		localStorage.removeItem(tokenKey(target));
		localStorage.removeItem(LEGACY_TOKEN_KEY);
	} catch {
		/* 浏览器禁用存储仍可使用 Cookie。 */
	}
	activeBaseUrl = target;
}

export function adminBaseUrl(): string {
	if (!activeBaseUrl) throw new Error(i18n.t("runtime.adminNotReady"));
	return activeBaseUrl;
}
