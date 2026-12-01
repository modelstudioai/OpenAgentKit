const server = document.querySelector("#server");
const apiBaseUrl = window.__OPENAGENTPACK_KIT__?.apiBaseUrl;
if (server) server.textContent = apiBaseUrl ? `服务器：${apiBaseUrl}` : "未写入服务器地址";

declare global {
	interface Window {
		__OPENAGENTPACK_KIT__?: { apiBaseUrl?: string };
	}
}

export {};
