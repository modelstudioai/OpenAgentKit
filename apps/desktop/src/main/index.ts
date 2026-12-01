import { existsSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, shell } from "electron";
import { devWebUrl, webDistDir } from "./paths.ts";
import { startStaticServer } from "./web-server.ts";

declare const __KIT_DESKTOP_SERVER_URL__: string;

let staticServer: { close: () => Promise<void> } | null = null;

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

function createWindow(): { win: BrowserWindow; showFailure: () => Promise<void> } {
	const win = new BrowserWindow({
		width: 1200,
		height: 800,
		show: false,
		autoHideMenuBar: true,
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
		shell.openExternal(url).catch((error: unknown) => console.error(error));
		return { action: "deny" };
	});
	win.webContents.on("will-navigate", (event, url) => {
		const current = win.webContents.getURL();
		if (!current || new URL(url).origin === new URL(current).origin) return;
		event.preventDefault();
		shell.openExternal(url).catch((error: unknown) => console.error(error));
	});
	let showingFailure = false;
	const showFailure = async () => {
		if (showingFailure) return;
		showingFailure = true;
		console.error(`[desktop] 体验页没有打开。服务器地址：${publicBaseUrl() || "未写入"}`);
		try {
			const devPage = process.env.ELECTRON_RENDERER_URL;
			if (devPage) await win.loadURL(devPage);
			else await win.loadFile(failurePage());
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
		return;
	}
	const root = webDistDir({
		packaged: app.isPackaged,
		resourcesPath: process.resourcesPath,
		moduleDir: import.meta.dirname,
	});
	const server = await startStaticServer(root);
	staticServer = server;
	await win.loadURL(server.url);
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
		await showFailure();
	}
});
