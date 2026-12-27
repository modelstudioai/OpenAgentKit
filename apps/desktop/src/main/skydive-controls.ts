import { BrowserWindow, screen } from "electron";

/** 本地静态控制条没有 preload、业务 Cookie 或脚本，按键只发给主进程。 */
export class SkyControls {
	private bar?: BrowserWindow;
	private mode = "";
	private navigation = 0;
	constructor(private readonly act: (action: string) => void) {}
	show(phase: string | undefined, mic: boolean, shared: boolean) {
		const control = phase === "needs_input" ? "open" : phase === "paused" ? "resume" : "pause";
		const mode = [control, mic, shared].join();
		if (this.bar && !this.bar.isDestroyed() && mode === this.mode) return;
		this.mode = mode;
		if (!this.bar || this.bar.isDestroyed()) {
			const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
			const bar = new BrowserWindow({
				type: "panel",
				show: false,
				frame: false,
				focusable: false,
				alwaysOnTop: true,
				resizable: false,
				skipTaskbar: true,
				width: 362,
				height: 44,
				x: area.x + Math.round((area.width - 362) / 2),
				y: area.y + 16,
				webPreferences: {
					sandbox: true,
					contextIsolation: true,
					nodeIntegration: false,
					javascript: false,
					partition: "skydive-controls",
				},
			});
			this.bar = bar;
			bar.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
			bar.setContentProtection(true);
			bar.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
			bar.webContents.on("will-navigate", (event) => {
				event.preventDefault();
				if (this.bar !== bar) return;
				const match = /^kit-control:\/\/(pause|resume|end|open)\/?$/.exec(event.url);
				if (match?.[1]) this.act(match[1]);
			});
		}
		const bar = this.bar;
		// 同一浮栏会连续加载不同模式。被新页面替换的导航不能显示或销毁新页面。
		const navigation = ++this.navigation;
		const html = `<!doctype html><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
 <title>Skydive</title>
 <style>:root{color-scheme:light dark}body{font:menu;margin:0;height:44px;display:flex;align-items:center;justify-content:space-evenly;-webkit-app-region:drag}a{-webkit-app-region:no-drag;text-decoration:none;color:LinkText;padding:6px}</style>
 <a href="kit-control://open">Skydive</a><span>${mic ? "语音 " : ""}${shared ? "共享中" : ""}</span>
 <a href="kit-control://${control}">${control === "open" ? "回答" : control === "resume" ? "继续" : "暂停"}</a><a href="kit-control://end">结束</a>`;
		void bar
			.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
			.then(() => {
				if (bar === this.bar && navigation === this.navigation && !bar.isDestroyed()) bar.showInactive();
			})
			.catch(() => {
				if (this.bar === bar && navigation === this.navigation) this.close();
			});
	}
	close() {
		const previous = this.bar;
		this.bar = undefined;
		if (previous && !previous.isDestroyed()) previous.destroy();
	}
}
