import { BrowserWindow, screen } from "electron";

type Action = "pause" | "resume" | "open" | "end";
type Target = { id?: string; control: number };
type Page = Target & { button: ReturnType<typeof controlButton>; mic: boolean; shared: boolean };

function controlButton(phase: string): { action?: Action; label: string; status: string } {
	if (phase === "needs_input") return { action: "open", label: "回答问题", status: "" };
	if (phase === "paused") return { action: "resume", label: "交给 Agent", status: "· 已暂停" };
	if (phase && ["starting", "running", "observing", "checking"].includes(phase))
		return { action: "pause", label: "我来接管", status: "· Agent 操作中" };
	return { label: "", status: "" };
}

/** 本地静态控制条没有 preload、业务 Cookie 或脚本，按键只发给主进程。 */
export class SkyControls {
	private bar?: BrowserWindow;
	private mode = "";
	private navigation = 0;
	private click?: (url: string) => void;
	constructor(private readonly act: (action: Action, target: Target) => void) {}
	show({ phase, id, control }: Target & { phase: string }, mic: boolean, shared: boolean) {
		const button = controlButton(phase);
		const mode = [button.action, mic, shared, id, control].join();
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
				width: 418,
				height: 52,
				x: area.x + Math.round((area.width - 418) / 2),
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
		this.render(this.bar, { button, id, control, mic, shared }, true);
	}
	private render(bar: BrowserWindow, page: Page, retry: boolean) {
		const {
			button: { action, label, status },
			id,
			control,
			mic,
			shared,
		} = page;
		// 同一浮栏会连续加载不同模式。被新页面替换的导航不能显示或销毁新页面。
		const navigation = ++this.navigation;
		const current = () => bar === this.bar && navigation === this.navigation && !bar.isDestroyed();
		const href = (name: Action) => `kit-control://${name}/${navigation}`;
		const html = `<!doctype html><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
 <title>Skydive</title>
 <style>
 :root{color-scheme:light dark}body{font:menu;margin:0;height:52px;display:flex;align-items:center;justify-content:space-evenly;-webkit-app-region:drag}
 a{-webkit-app-region:no-drag;text-decoration:none;color:CanvasText;padding:6px}
 .primary{font-weight:650;font-size:14px;padding:8px 14px;border-radius:9px;color:HighlightText;background:Highlight}
 .brand{font-weight:650}span{font-size:12px}
 </style>
 <a class="brand" href="${href("open")}">Skydive</a>
 <span>${mic ? "语音 " : ""}${shared ? "共享中 " : ""}${status}</span>
 ${action ? `<a class="primary" href="${href(action)}">${label}</a>` : ""}
 <a href="${href("end")}">结束</a>`;
		void bar
			.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
			.then(() => {
				if (!current()) return;
				// 只接受已加载页面实际渲染的链接。任务和接管代次保留在主进程，不能在点击时补填。
				this.click = (url) => {
					const name = (["open", action, "end"] as const).find((item) => item && href(item) === url);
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
