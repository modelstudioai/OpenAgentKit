import { BrowserWindow, screen } from "electron";

type Action = "pause" | "resume" | "open" | "end";
type Target = { id?: string; control: number };
type Page = Target & { action: Action; mic: boolean; shared: boolean };

/** 本地静态控制条没有 preload、业务 Cookie 或脚本，按键只发给主进程。 */
export class SkyControls {
	private bar?: BrowserWindow;
	private mode = "";
	private navigation = 0;
	private click?: (url: string) => void;
	constructor(private readonly act: (action: Action, target: Target) => void) {}
	show({ phase, id, control }: Target & { phase: string }, mic: boolean, shared: boolean) {
		const action = phase === "needs_input" ? "open" : phase === "paused" ? "resume" : "pause";
		const mode = [action, mic, shared, id, control].join();
		if (this.bar && !this.bar.isDestroyed() && mode === this.mode) return;
		this.click = undefined;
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
				if (this.bar === bar && !bar.isDestroyed()) this.click?.(event.url);
			});
		}
		this.render(this.bar, { action, id, control, mic, shared }, true);
	}
	private render(bar: BrowserWindow, page: Page, retry: boolean) {
		const { action, id, control, mic, shared } = page;
		// 同一浮栏会连续加载不同模式。被新页面替换的导航不能显示或销毁新页面。
		const navigation = ++this.navigation;
		const current = () => bar === this.bar && navigation === this.navigation && !bar.isDestroyed();
		const href = (name: Action) => `kit-control://${name}/${navigation}`;
		const html = `<!doctype html><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
 <title>Skydive</title>
 <style>:root{color-scheme:light dark}body{font:menu;margin:0;height:44px;display:flex;align-items:center;justify-content:space-evenly;-webkit-app-region:drag}a{-webkit-app-region:no-drag;text-decoration:none;color:LinkText;padding:6px}</style>
 <a href="${href("open")}">Skydive</a><span>${mic ? "语音 " : ""}${shared ? "共享中" : ""}</span>
 <a href="${href(action)}">${action === "open" ? "回答" : action === "resume" ? "继续" : "暂停"}</a><a href="${href("end")}">结束</a>`;
		void bar
			.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
			.then(() => {
				if (!current()) return;
				// 只接受已加载页面实际渲染的链接。任务和接管代次保留在主进程，不能在点击时补填。
				this.click = (url) => {
					const name = (["open", action, "end"] as const).find((item) => href(item) === url);
					if (name) this.act(name, { id, control });
				};
				bar.showInactive();
			})
			.catch((error) => {
				if (!current()) return;
				if (!retry || error?.code !== "ERR_ABORTED") return this.close();
				// macOS 上旧链接可先打断最新 loadURL，再送达 will-navigate。
				// 下一次事件循环只重建一次本地页面，换新链接，不重放动作。
				setImmediate(() => {
					if (current()) this.render(bar, page, false);
				});
			});
	}
	close() {
		const previous = this.bar;
		this.bar = undefined;
		this.click = undefined;
		if (previous && !previous.isDestroyed()) previous.destroy();
	}
}
