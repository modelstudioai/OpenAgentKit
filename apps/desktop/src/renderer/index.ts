const server = document.querySelector("#server");
const lead = document.querySelector("#lead");
const params = new URLSearchParams(window.location.search);
const apiBaseUrl = window.__OPENAGENTPACK_KIT__?.apiBaseUrl;
if (params.get("reason") === "port") {
	const port = params.get("port") ?? "";
	if (lead) {
		lead.textContent = `体验页端口 ${port} 已被占用。安装包的企业登录回跳需要这个固定端口。请先关掉占用它的程序。`;
	}
} else if (server) {
	server.textContent = apiBaseUrl ? `服务器：${apiBaseUrl}` : "未写入服务器地址";
}

declare global {
	interface Window {
		__OPENAGENTPACK_KIT__?: { apiBaseUrl?: string };
	}
}

export {};
