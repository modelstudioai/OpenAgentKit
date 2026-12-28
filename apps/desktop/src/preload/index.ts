import { contextBridge, ipcRenderer } from "electron";

function argument(name: string) {
	const key = `--kit-${name}=`;
	return process.argv.find((arg) => arg.startsWith(key))?.slice(key.length);
}

// 沙箱 preload 也会随身份源页面重新加载。仅站点顶层文档有专用接口。
if (process.isMainFrame && ["https:", "http:"].includes(location.protocol) && location.origin === argument("origin")) {
	const role = argument("role");
	const transaction = argument("transaction");
	const ready = (version: number) => ipcRenderer.invoke("kit:ready", version);
	if (role === "main" || role === "login") {
		contextBridge.exposeInMainWorld("__OPENAGENTPACK_KIT__", { apiBaseUrl: argument("api") || location.origin });
		contextBridge.exposeInMainWorld(
			"kitDesktop",
			role === "main"
				? {
						version: 2,
						role,
						ready,
						supportsAccountLink: true,
						supportsLoginSources: true,
						...(process.platform === "darwin" && process.arch === "arm64"
							? {
									skydive: (session: string, request: unknown) => ipcRenderer.invoke("kit:sky", session, request),
									onSkydive: (listener: (message: unknown) => void) => {
										const receive = (_: Electron.IpcRendererEvent, message: unknown) => listener(message);
										ipcRenderer.on("kit:sky-event", receive);
										return () => {
											ipcRenderer.off("kit:sky-event", receive);
										};
									},
								}
							: {}),
						localTools: (request: unknown) => ipcRenderer.invoke("kit:local-tools", request),
						openLogin: (provider: unknown, sessionId?: string) => ipcRenderer.invoke("kit:login", provider, sessionId),
						confirm: (ticket: string, identity: unknown) => ipcRenderer.invoke("kit:confirm", ticket, identity),
					}
				: {
						version: 2,
						role,
						ready,
						provider: JSON.parse(decodeURIComponent(argument("provider") || "null")),
						authorize: (state: string) => ipcRenderer.sendSync("kit:authorize", transaction, state),
						linkSessionId: argument("link-session") || undefined,
						onboarding: (pending: unknown) => ipcRenderer.invoke("kit:onboarding", transaction, pending),
						complete: (identity: unknown) => ipcRenderer.invoke("kit:complete", transaction, identity),
					},
		);
	}
}
