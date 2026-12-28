import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, type IpcMainInvokeEvent, ipcMain, session, shell, utilityProcess } from "electron";
import { LoginHandoff, linkId } from "./handoff.ts";
import { DesktopTools } from "./local-tools.ts";
import { readSource } from "./login-source.ts";
import { attachLoginView } from "./login-view.ts";
import {
	decidePreviewNavigation,
	decideWindowOpen,
	type EnterpriseLogin,
	loginPolicy,
	mainNavigation,
} from "./navigation.ts";
import { devWebUrl, sitePartition } from "./paths.ts";
import { Skydive } from "./skydive.ts";

declare const __KIT_DESKTOP_SERVER_URL__: string;
declare const __KIT_DESKTOP_DEV_API__: string;
const development = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL;
const site = development ? devWebUrl(process.env.KIT_WEB_DEV_PORT) : __KIT_DESKTOP_SERVER_URL__;
const origin = new URL(site).origin;
const api = (development && __KIT_DESKTOP_DEV_API__) || origin;
let checking: AbortController | undefined;
const partition = sitePartition(origin);
const offline = development
	? new URL(process.env.ELECTRON_RENDERER_URL as string).href
	: pathToFileURL(join(import.meta.dirname, "../renderer/index.html")).href;
const preload = join(import.meta.dirname, "../preload/index.cjs");
const sky = new Skydive(() => main);
const tools = new DesktopTools(
	api,
	() => utilityProcess.fork(join(import.meta.dirname, "local-worker.cjs"), [], { serviceName: "OpenAgentKit Tools" }),
	async (kind) => {
		const file = kind === "mcpConfig";
		const options = /^en(?:$|[-_])/i.test(app.getLocale())
			? {
					configure: "Choose a folder to share with this conversation",
					mcpConfig: "Choose a trusted MCP configuration. Tool discovery starts the configured local services.",
					skillsDir: "Choose a local Skill folder",
				}
			: {
					configure: "授权当前会话访问的文件夹",
					mcpConfig: "选择受信的 MCP 配置，发现工具时将启动其中的本地服务",
					skillsDir: "选择本机 Skill 文件夹",
				};
		const result = await dialog.showOpenDialog(main, {
			title: options[kind],
			message: options[kind],
			properties: [file ? "openFile" : "openDirectory"],
			filters: file ? [{ name: "MCP", extensions: ["json", "toml"] }] : [],
		});
		return result.canceled ? undefined : result.filePaths[0];
	},
	{
		workspace: () => app.getPath("userData"),
		run: (id, kind, text, ticket) => sky.remote(id, kind, text, ticket),
		stop: (reason) => sky.stopRemote(reason),
	},
);

type WindowRole = "main" | "login";
let main: BrowserWindow;
let current:
	| {
			win: BrowserWindow;
			contents: Electron.WebContents;
			handoff: LoginHandoff;
			policy: ReturnType<typeof loginPolicy>;
			timer: NodeJS.Timeout;
	  }
	| undefined;
const readyWindows = new WeakSet<BrowserWindow>();
const watchdog = new Map<BrowserWindow, NodeJS.Timeout>();

function cancelLogin() {
	checking?.abort();
	checking = undefined;
	const previous = current;
	if (!previous) return;
	current = undefined;
	clearTimeout(previous.timer);
	previous.handoff.cancel();
	if (!previous.win.isDestroyed()) previous.win.destroy();
}

function clearWatch(win: BrowserWindow) {
	clearTimeout(watchdog.get(win));
	watchdog.delete(win);
}
function createWindow(role: WindowRole, handoff?: LoginHandoff, provider?: EnterpriseLogin) {
	const login = role === "login";
	const allowLogin = loginPolicy(site, provider, development);
	const webPreferences = {
		sandbox: true,
		contextIsolation: true,
		nodeIntegration: false,
		nodeIntegrationInSubFrames: false,
		preload,
		partition,
		additionalArguments: [
			`--kit-origin=${origin}`,
			`--kit-role=${role}`,
			`--kit-api=${api}`,
			`--kit-provider=${provider ? encodeURIComponent(JSON.stringify(provider)) : ""}`,
			`--kit-transaction=${handoff?.transaction ?? ""}`,
			`--kit-link-session=${handoff?.linkSessionId ?? ""}`,
		],
	};
	const win = new BrowserWindow({
		title: "OpenAgentKit",
		width: login ? 810 : 1200,
		height: 800,
		show: false,
		autoHideMenuBar: true,
		// 500px 居中认证卡片两侧留出浮动取消按钮和系统边框的空间。
		...(login ? { parent: main, modal: true, minWidth: 660, minHeight: 200, fullscreenable: false } : {}),
		webPreferences: login
			? { sandbox: true, contextIsolation: true, nodeIntegration: false, partition }
			: webPreferences,
	});
	if (login) {
		const parent = main.getBounds();
		const child = win.getBounds();
		win.setPosition(
			Math.round(parent.x + (parent.width - child.width) / 2),
			Math.round(parent.y + (parent.height - child.height) / 2),
		);
	}
	function cancelThisLogin() {
		if (current?.win === win) cancelLogin();
	}
	const contents = login ? attachLoginView(win, webPreferences, cancelThisLogin) : win.webContents;
	let failed = false;
	function fail() {
		if (win.isDestroyed() || failed) return;
		if (!login) {
			sky.close();
			tools.close();
		}
		failed = true;
		clearWatch(win);
		if (!login) cancelLogin();
		void contents.loadURL(offline).catch(() => {
			if (!win.isDestroyed()) win.close();
		});
		win.show();
	}
	function retrySite() {
		if (login) cancelThisLogin();
		else open();
	}
	function open() {
		failed = false;
		const url = new URL(site);
		if (login) url.searchParams.set("desktop-sso", "1");
		void contents.loadURL(url.href).catch(fail);
	}
	win.on("closed", () => {
		if (!login) {
			sky.close();
			tools.close();
		}
		clearWatch(win);
		if (!login || current?.win === win) cancelLogin();
	});
	contents.on("render-process-gone", fail);
	contents.on("did-fail-load", (_event, code, _description, _url, top) => {
		if (top && code !== -3) fail();
	});
	contents.on("did-start-navigation", (event) => {
		if (!event.isMainFrame || event.isSameDocument) return;
		clearWatch(win);
		readyWindows.delete(win);
		if (!login) {
			sky.close();
			tools.close();
		}
		if (!login) cancelLogin();
		if (event.url !== offline && URL.canParse(event.url) && new URL(event.url).origin === origin)
			watchdog.set(win, setTimeout(fail, 30000));
	});
	contents.on("will-navigate", (event) => {
		if (contents.getURL() === offline) {
			event.preventDefault();
			if (event.url === `${offline}?retry=1`) retrySite();
			return;
		}
		if (login) {
			if (!allowLogin(event.url)) {
				event.preventDefault();
				fail();
			}
			return;
		}
		const choice = mainNavigation(event.url, origin, false);
		if (choice !== "allow") event.preventDefault();
		if (choice === "external" && !current && !checking) void shell.openExternal(event.url).catch(() => {});
	});
	contents.on("will-redirect", (event) => {
		if (!event.isMainFrame) return;
		if (login ? allowLogin(event.url) : mainNavigation(event.url, origin, true) === "allow") return;
		event.preventDefault();
		fail();
	});
	contents.setWindowOpenHandler(({ url }) => {
		if (login || contents.getURL() === offline) return { action: "deny" };
		const choice = decideWindowOpen(url);
		if (choice === "preview")
			return {
				action: "allow",
				overrideBrowserWindowOptions: {
					autoHideMenuBar: true,
					webPreferences: {
						sandbox: true,
						contextIsolation: true,
						nodeIntegration: false,
						nodeIntegrationInSubFrames: false,
						preload: undefined,
						additionalArguments: [],
					},
				},
			};
		if (choice === "external" && !current && !checking) void shell.openExternal(url).catch(() => {});
		return { action: "deny" };
	});
	contents.on("did-create-window", (child) => {
		child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
		const check = (event: Electron.Event & { url: string }) => {
			if (decidePreviewNavigation(event.url, origin) !== "allow") event.preventDefault();
		};
		child.webContents.on("will-navigate", check);
		child.webContents.on("will-redirect", check);
	});
	if (!login)
		win.once("ready-to-show", () => {
			if (!win.isDestroyed() && (failed || !watchdog.has(win))) win.show();
		});
	open();
	return { win, contents, policy: allowLogin };
}

function trusted(event: IpcMainInvokeEvent | Electron.IpcMainEvent, win?: BrowserWindow, handshake = false) {
	const frame = event.senderFrame;
	if (
		!win ||
		(!handshake && !readyWindows.has(win)) ||
		win.isDestroyed() ||
		event.sender !== (win === main ? main.webContents : current?.contents) ||
		!frame ||
		frame !== event.sender.mainFrame ||
		!URL.canParse(frame.url) ||
		!/^https?:/.test(frame.url) ||
		new URL(frame.url).origin !== origin
	)
		throw new Error("无效的桌面窗口");
	return win;
}

ipcMain.handle("kit:ready", (event, version) => {
	const win = trusted(event, event.sender === main.webContents ? main : current?.win, true);
	if (version !== 2) throw new Error("桌面版本不兼容");
	if (win !== main && !current?.policy.handshake(event.senderFrame!.url)) {
		cancelLogin();
		throw new Error("登录窗口回调无效");
	}
	readyWindows.add(win);
	clearWatch(win);
	win.show();
	return 2;
});
ipcMain.handle("kit:sky", async (event, id, cmd) => {
	const frame = event.senderFrame;
	trusted(event, main);
	const reply = await sky.request(id, cmd);
	trusted(event, main);
	if (frame !== main.webContents.mainFrame) throw Error("页面已切换");
	return reply;
});
ipcMain.handle("kit:local-tools", async (event, request: unknown) => {
	const frame = event.senderFrame;
	trusted(event, main);
	const result = await tools.request(request);
	trusted(event, main);
	if (!frame || frame !== main.webContents.mainFrame) throw new Error("页面已切换");
	return result;
});
ipcMain.handle("kit:login", async (event, config, sessionId) => {
	trusted(event, main);
	if (current) {
		current.win.focus();
		throw new Error("已有企业登录正在进行");
	}
	if (checking) throw new Error("正在核对登录来源");
	const request = new AbortController();
	checking = request;
	try {
		const frame = event.senderFrame;
		const provider = await readSource(
			api,
			config,
			site,
			development,
			AbortSignal.any([request.signal, AbortSignal.timeout(10000)]),
		);
		request.signal.throwIfAborted();
		trusted(event, main);
		if (!frame || frame !== event.sender.mainFrame) throw new Error("无效的桌面窗口");
		const handoff = new LoginHandoff(randomUUID(), linkId(sessionId), provider.id);
		const { win, contents, policy } = createWindow("login", handoff, provider);
		current = {
			win,
			contents,
			policy,
			handoff,
			timer: setTimeout(
				() => {
					if (current?.handoff === handoff) cancelLogin();
				},
				10 * 60 * 1000,
			),
		};
		return handoff.result;
	} finally {
		if (checking === request) checking = undefined;
	}
});
// 仅在跳转之前同步登记一次公开 state，确保 PAR 也校验同一交易。
ipcMain.on("kit:authorize", (event, id, state) => {
	try {
		trusted(event, current?.win);
		event.returnValue = !!current && id === current.handoff.transaction && current.policy.bind(state);
	} catch {
		event.returnValue = false;
	}
});
ipcMain.handle("kit:onboarding", (event, id, pending) => {
	trusted(event, current?.win);
	if (!current || id !== current.handoff.transaction || !current.policy.completed()) return false;
	current.handoff.transfer(pending);
	cancelLogin();
	return true;
});
ipcMain.handle("kit:complete", (event, id, receipt) => {
	trusted(event, current?.win);
	if (!current || id !== current.handoff.transaction || !current.policy.completed()) return false;
	current.handoff.offer(receipt);
	return true;
});
ipcMain.handle("kit:confirm", (event, id, actual) => {
	trusted(event, main);
	if (!current || id !== current.handoff.transaction || !current.policy.completed()) return false;
	try {
		return actual !== null && current.handoff.confirm(id, actual);
	} finally {
		cancelLogin();
	}
});

app.on("window-all-closed", () => app.quit());
app.on("before-quit", cancelLogin);
app.on("before-quit", () => {
	sky.close();
	tools.close();
});
app.whenReady().then(() => {
	const siteSession = session.fromPartition(partition);
	siteSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
		callback(
			(permission === "notifications" ||
				(permission === "media" &&
					sky.micAllowed &&
					"mediaTypes" in details &&
					details.mediaTypes?.length === 1 &&
					details.mediaTypes[0] === "audio")) &&
				_contents === main?.webContents &&
				details.isMainFrame &&
				URL.canParse(details.requestingUrl) &&
				new URL(details.requestingUrl).origin === origin,
		);
	});
	main = createWindow("main").win;
	sky.install();
});
