import { join } from "node:path";

/** 安装包体验页的固定回环端口。Keycloak 回跳地址和 Web Origin 按这个源登记。 */
export const DESKTOP_PAGE_PORT = 47321;

export function desktopPageUrl(): string {
	return `http://127.0.0.1:${DESKTOP_PAGE_PORT}/`;
}

export function webDistDir(input: { packaged: boolean; resourcesPath: string; moduleDir: string }): string {
	if (input.packaged) return join(input.resourcesPath, "web");
	return join(input.moduleDir, "../../../web/dist");
}

/** 与 scripts/dev-web-port.ts 的端口规则一致，开发窗口打开本机体验页。 */
export function devWebUrl(portValue?: string): string {
	const configured = portValue?.trim() || "5173";
	const port = Number(configured);
	if (!/^\d+$/.test(configured) || port < 1 || port > 65535) {
		throw new Error("KIT_WEB_DEV_PORT 必须是 1 到 65535 之间的端口号");
	}
	return `http://localhost:${port}/`;
}
