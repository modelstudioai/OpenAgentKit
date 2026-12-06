import { existsSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, type Event, nativeTheme, shell } from "electron";
import {
	createNavigationPolicy,
	decidePreviewNavigation,
	decideWindowOpen,
	isReturnShortcut,
	returnToAppScript,
	shouldOfferAppReturn,
	windowBackground,
	windowSurface,
} from "./navigation.ts";
import { DESKTOP_PAGE_PORT, devWebUrl, webDistDir } from "./paths.ts";
import { desktopFailureQuery, startStaticServer } from "./web-server.ts";

declare const __KIT_DESKTOP_SERVER_URL__: string;

let staticServer: { close: () => Promise<void> } | null = null;
let appOrigin = "";
let appUrl = "";
const navigation = createNavigationPolicy(() => appOrigin);

function publicBaseUrl(): string {
	return typeof __KIT_DESKTOP_SERVER_URL__ === "string" ? __KIT_DESKTOP_SERVER_URL__ : "";
}

function preloadFile(): string {
	const dir = join(import.meta.dirname, "../preload");
	for (const name of ["index.js", "index.mjs", "index.cjs"]) {
		const file = join(dir, name);
		if (existsSync(file)) return file;
	}
	throw new Error("找不到 preload 构建产物");
}

function failurePage(): string {
	return join(import.meta.dirname, "../renderer/index.html");
}

function openExternal(url: string) {
	shell.openExternal(url).catch((error: unknown) => console.error(error));
}

function rememberApp(url: string) {
	try {
		appOrigin = new URL(url).origin;
		appUrl = url;
	} catch {
		appOrigin = "";
		appUrl = "";
	}
}

function paintWindow(win: BrowserWindow, url: string) {
	win.setBackgroundColor(windowBackground(windowSurface(appOrigin, url), nativeTheme.shouldUseDarkColors));
}

function returnToApp(win: BrowserWindow) {
	if (!appUrl) return;
	navigation.reset();
	paintWindow(win, appUrl);
	win.loadURL(appUrl).catch((error: unknown) => console.error(error));
}

function installReturnControl(win: BrowserWindow) {
	if (!shouldOfferAppReturn(appOrigin, win.webContents.getURL()) || !appUrl) return;
	win.webContents.executeJavaScript(returnToAppScript(appUrl)).catch((error: unknown) => console.error(error));
}

function handleMainNavigation(win: BrowserWindow, event: Event, current: string, target: string) {
	const decision = navigation.main(current, target);
	if (decision !== "allow") {
		event.preventDefault();
		if (decision === "external") openExternal(target);
		return;
	}
	paintWindow(win, target);
}

function lockPreviewWindow(child: BrowserWindow) {
	child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
	child.webContents.on("will-navigate", (event, url) => {
		if (decidePreviewNavigation(url) === "allow") return;
		event.preventDefault();
	});
}

function createWindow(): { win: BrowserWindow; showFailure: (error?: unknown) => Promise<void> } {
	const win = new BrowserWindow({
		width: 1200,
		height: 800,
		show: false,
		autoHideMenuBar: true,
		backgroundColor: windowBackground("app", nativeTheme.shouldUseDarkColors),
		title: "OpenAgentKit",
		webPreferences: {
			preload: preloadFile(),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		},
	});
	win.once("ready-to-show", () => win.show());
	win.webContents.setWindowOpenHandler(({ url }) => {
		const decision = decideWindowOpen(url);
		if (decision === "preview") {
			return {
				action: "allow",
				overrideBrowserWindowOptions: {
					autoHideMenuBar: true,
					webPreferences: {
						sandbox: true,
						contextIsolation: true,
						nodeIntegration: false,
						nodeIntegrationInSubFrames: false,
					},
				},
			};
		}
		if (decision === "external") openExternal(url);
		return { action: "deny" };
	});
	win.webContents.on("did-create-window", (child) => lockPreviewWindow(child));
	win.webContents.on("will-navigate", (event, url) => {
		handleMainNavigation(win, event, win.webContents.getURL(), url);
	});
	win.webContents.on("did-navigate", (_event, url) => {
		navigation.landed(url);
		paintWindow(win, url);
	});
	nativeTheme.on("updated", () => paintWindow(win, win.webContents.getURL()));
	win.webContents.on("did-finish-load", () => installReturnControl(win));
	win.webContents.on("before-input-event", (event, input) => {
		if (!isReturnShortcut(input) || !shouldOfferAppReturn(appOrigin, win.webContents.getURL())) return;
		event.preventDefault();
		returnToApp(win);
	});
	win.on("app-command", (event, command) => {
		if (command !== "browser-backward" || !shouldOfferAppReturn(appOrigin, win.webContents.getURL())) return;
		event.preventDefault();
		returnToApp(win);
	});
	let showingFailure = false;
	const showFailure = async (error?: unknown) => {
		if (showingFailure) return;
		showingFailure = true;
		console.error(`[desktop] 体验页没有打开。服务器地址：${publicBaseUrl() || "未写入"}`, error);
		const query = desktopFailureQuery(error);
		try {
			const devPage = process.env.ELECTRON_RENDERER_URL;
			if (devPage) {
				const url = new URL(devPage);
				for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
				await win.loadURL(url.href);
			} else {
				await win.loadFile(failurePage(), { query });
			}
		} finally {
			win.show();
		}
	};
	win.webContents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
		if (!isMainFrame || code === -3) return;
		showFailure().catch((error: unknown) => console.error(error));
	});
	return { win, showFailure };
}

async function openExperience(win: BrowserWindow): Promise<void> {
	if (process.env.ELECTRON_RENDERER_URL) {
		await win.loadURL(devWebUrl(process.env.KIT_WEB_DEV_PORT));
		rememberApp(win.webContents.getURL());
		return;
	}
	const root = webDistDir({
		packaged: app.isPackaged,
		resourcesPath: process.resourcesPath,
		moduleDir: import.meta.dirname,
	});
	const server = await startStaticServer(root, DESKTOP_PAGE_PORT);
	staticServer = server;
	await win.loadURL(server.url);
	rememberApp(server.url);
}

app.on("before-quit", () => {
	staticServer?.close().catch((error: unknown) => console.error(error));
});

app.on("window-all-closed", () => app.quit());

app.whenReady().then(async () => {
	const { win, showFailure } = createWindow();
	try {
		await openExperience(win);
	} catch (error) {
		console.error(error);
		await showFailure(error);
	}
});
