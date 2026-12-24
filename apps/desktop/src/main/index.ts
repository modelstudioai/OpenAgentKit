import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
	app,
	BrowserWindow,
	dialog,
	type IpcMainInvokeEvent,
	ipcMain,
	powerMonitor,
	screen,
	session,
	shell,
	utilityProcess,
} from "electron";
import { ComputerUse } from "./computer-use.ts";
import { readHangzhouWeather } from "./hangzhou-weather.ts";
import type { ComputerUseRelease } from "./computer-use-install.ts";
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

declare const __KIT_DESKTOP_SERVER_URL__: string;
declare const __KIT_DESKTOP_DEV_API__: string;
declare const __KIT_COMPUTER_USE_RELEASE__: ComputerUseRelease | null;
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
const computer = new ComputerUse({
	cache: join(app.getPath("userData"), "computer-use"),
	serverOrigin: new URL(api).origin,
	release: __KIT_COMPUTER_USE_RELEASE__ ?? undefined,
	developmentRoot: app.isPackaged ? undefined : process.env.KIT_FREEFALL_DEV_RUNTIME,
	readHangzhouWeather,
	hasDisplay(display) {
		return screen.getAllDisplays().some(({ id }) => String(id >>> 0) === display);
	},
	async chooseDisplay() {
		const en = /^en(?:$|[-_])/i.test(app.getLocale());
		const primary = screen.getPrimaryDisplay().id;
		const displays = screen.getAllDisplays().filter(({ id }) => id !== -1 && id !== -10);
		if (!displays.length) throw new Error("没有可授权的显示器");
		const labels = displays.map(({ label, size, id }, index) => {
			const mainScreen = id === primary ? (en ? " · Main" : " · 主屏幕") : "";
			return en
				? `Display ${index + 1} · ${label || "Screen"} · ${size.width}×${size.height}${mainScreen}`
				: `显示器 ${index + 1} · ${label || "屏幕"} · ${size.width}×${size.height}${mainScreen}`;
		});
		const answer = await dialog.showMessageBox(main, {
			type: "warning",
			title: "Computer Use",
			message: en ? "Choose a display to share in this conversation" : "选择要授权给当前会话的显示器",
			detail: en
				? "After you approve a task, Freefall can see and operate windows on the display you select. Kit Server forwards its images to the planning model. Turn off Computer Use or stop the task to revoke access."
				: "每项任务经你确认后，Freefall 可查看并操作所选显示器上的窗口。画面会经 Kit Server 发给规划模型。关闭 Computer Use 或停止任务即可撤销执行权限。",
			buttons: [en ? "Cancel" : "取消", ...labels],
			defaultId: 0,
			cancelId: 0,
		});
		const chosen = displays[answer.response - 1];
		return chosen && String(chosen.id >>> 0);
	},
	async fetchForMember(path, init) {
		const transport = main.webContents.session;
		const base = new URL(api).origin;
		const cookieHeaders = { Origin: origin, "X-Kit-Session": "cookie" };
		const identity = await transport.fetch(new URL("/api/kit/auth/me", base).href, {
			credentials: "include",
			redirect: "error",
			signal: init.signal,
			headers: cookieHeaders,
		});
		if (!identity.ok) return identity;
		const { data } = (await identity.json()) as { data?: { session_id?: string } };
		if (!data?.session_id) throw new Error("无法确认当前 Kit 登录会话");
		return transport.fetch(new URL(path, base).href, {
			...init,
			credentials: "include",
			redirect: "error",
			headers: { ...init.headers, ...cookieHeaders, "X-Kit-Session-Id": data.session_id },
		});
	},
	async confirmTask(task, display, signal) {
		const en = /^en(?:$|[-_])/i.test(app.getLocale());
		const selected = screen.getAllDisplays().find(({ id }) => String(id >>> 0) === display);
		if (!selected) return false;
		const displayName = `${selected.label || display} · ${selected.size.width}×${selected.size.height}`;
		const action = task.action;
		const detail =
			action?.action === "send_hangzhou_weather_dingtalk_self"
				? en
					? `Display: ${displayName}\n\nFind today's Hangzhou forecast on China Weather, then switch to the already open DingTalk self-chat “${action.recipient}” on this display. ${action.verify_only ? "Read back today’s existing forecast only. Sending is disabled." : "Check for an existing forecast for today, send the verified conditions and temperatures once if needed, and read back the chat."}\n\nRequest: ${task.text}`
					: `显示器：${displayName}\n\n在浏览器查找中国天气网的杭州今日预报，切换到此屏已打开的钉钉本人私聊「${action.recipient}」。${action.verify_only ? "仅查重并回读今天的杭州预报，本次禁止发送。" : "先检查今天的杭州预报是否已发过，按页面核实的天气和气温最多发送一次，并回读私聊。"}\n\n任务：${task.text}`
				: en
					? `Display: ${displayName}\n\nRead the screen:\n${task.text}${action ? `\n\nSend one DingTalk self-chat message to ${action.recipient}:\n${action.message}` : ""}`
					: `显示器：${displayName}\n\n读取屏幕：\n${task.text}${action ? `\n\n向钉钉本人私聊「${action.recipient}」发送一条消息：\n${action.message}` : ""}`;
		const { response } = await dialog.showMessageBox(main, {
			type: "warning",
			title: "Computer Use",
			message: en ? "Approve this task?" : "批准本次 Computer Use 任务？",
			detail,
			buttons: en ? ["Cancel", "Confirm and start"] : ["取消", "确认并开始"],
			defaultId: 0,
			cancelId: 0,
			signal,
		});
		return response === 1;
	},
});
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
	computer,
);

type WindowRole = "main" | "login";
let main: BrowserWindow;
void app.whenReady().then(() => {
	const stop = () => computer.close();
	screen.on("display-added", stop);
	screen.on("display-removed", stop);
	screen.on("display-metrics-changed", stop);
	powerMonitor.on("suspend", stop);
	powerMonitor.on("lock-screen", stop);
});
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
			`--kit-computer-use=${!login && computer.supported() ? "1" : "0"}`,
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
		if (!login) tools.close();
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
		if (!login) tools.close();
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
		if (!login) tools.close();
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
app.on("before-quit", () => tools.close());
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
