import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, type IpcMainInvokeEvent, ipcMain, session, shell } from "electron";
import { LoginHandoff, linkId } from "./handoff.ts";
import { attachLoginView } from "./login-view.ts";
import {
	decidePreviewNavigation,
	decideWindowOpen,
	type EnterpriseLogin,
	loginPolicy,
	mainNavigation,
	parseEnterprise,
} from "./navigation.ts";
import { devWebUrl, sitePartition } from "./paths.ts";

declare const __KIT_DESKTOP_SERVER_URL__: string;
declare const __KIT_DESKTOP_DEV_API__: string;
const development = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL;
const site = development ? devWebUrl(process.env.KIT_WEB_DEV_PORT) : __KIT_DESKTOP_SERVER_URL__;
const origin = new URL(site).origin;
const partition = sitePartition(origin);
const offline = development
	? new URL(process.env.ELECTRON_RENDERER_URL as string).href
	: pathToFileURL(join(import.meta.dirname, "../renderer/index.html")).href;
const preload = join(import.meta.dirname, "../preload/index.cjs");

type WindowRole = "main" | "login";
let main: BrowserWindow;
let current:
	| { win: BrowserWindow; contents: Electron.WebContents; handoff: LoginHandoff; timer: NodeJS.Timeout }
	| undefined;
const readyWindows = new WeakSet<BrowserWindow>();
const watchdog = new Map<BrowserWindow, NodeJS.Timeout>();

function cancelLogin() {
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
			`--kit-api=${(development && __KIT_DESKTOP_DEV_API__) || origin}`,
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
		if (choice === "external") void shell.openExternal(event.url).catch(() => {});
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
		if (choice === "external") void shell.openExternal(url).catch(() => {});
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
	return { win, contents };
}

function trusted(event: IpcMainInvokeEvent, win?: BrowserWindow, handshake = false) {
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
	readyWindows.add(win);
	clearWatch(win);
	win.show();
	return 2;
});
ipcMain.handle("kit:login", (event, config, sessionId) => {
	trusted(event, main);
	if (current) {
		current.win.focus();
		throw new Error("已有企业登录正在进行");
	}
	const provider = parseEnterprise(config, development);
	if (!provider) throw new Error("当前站点未配置企业登录");
	const handoff = new LoginHandoff(randomUUID(), linkId(sessionId));
	const { win, contents } = createWindow("login", handoff, provider);
	current = { win, contents, handoff, timer: setTimeout(cancelLogin, 10 * 60 * 1000) };
	return handoff.result;
});
ipcMain.handle("kit:onboarding", (event, id, pending) => {
	trusted(event, current?.win);
	if (!current || id !== current.handoff.transaction) return false;
	current.handoff.transfer(pending);
	cancelLogin();
	return true;
});
ipcMain.handle("kit:complete", (event, id, receipt) => {
	trusted(event, current?.win);
	if (!current || id !== current.handoff.transaction) return false;
	current.handoff.offer(receipt);
	return true;
});
ipcMain.handle("kit:confirm", (event, id, actual) => {
	trusted(event, main);
	if (!current || id !== current.handoff.transaction) return false;
	try {
		return actual !== null && current.handoff.confirm(id, actual);
	} finally {
		cancelLogin();
	}
});

app.on("window-all-closed", () => app.quit());
app.on("before-quit", cancelLogin);
app.whenReady().then(() => {
	const siteSession = session.fromPartition(partition);
	siteSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
		callback(
			permission === "notifications" &&
				_contents === main?.webContents &&
				details.isMainFrame &&
				URL.canParse(details.requestingUrl) &&
				new URL(details.requestingUrl).origin === origin,
		);
	});
	main = createWindow("main").win;
});
