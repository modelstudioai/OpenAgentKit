import { type BrowserWindow, WebContentsView, type WebPreferences } from "electron";

const height = 48;
const toolbar = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action kit-cancel:">
<title>企业登录</title>
<style>
  :root { color-scheme: light dark }
  body { margin: 0; font: 14px system-ui; background: Canvas; color: CanvasText }
  form { box-sizing: border-box; height: ${height}px; padding: 0 16px; display: flex;
    align-items: center; justify-content: space-between; border-bottom: 1px solid light-dark(#ddd, #444) }
  button { display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 0 10px; cursor: pointer;
    font: inherit; font-weight: 500; color: inherit; background: ButtonFace; border: 1px solid ButtonBorder; border-radius: 8px }
  button:hover { background: light-dark(#e3e5e9, #45474b) }
  button:focus-visible { outline: 2px solid Highlight; outline-offset: 2px }
  kbd { font: 12px system-ui; color: light-dark(#555, #ddd) }
</style>
<form action="kit-cancel:/"><strong>企业登录</strong>
<button autofocus aria-keyshortcuts="Escape">取消登录<kbd aria-hidden="true">Esc</kbd></button></form></html>`;

/** 本地窗体保留顶部操作区，认证页独占下方视口，跨站导航时也不覆盖操作区。 */
export function attachLoginView(win: BrowserWindow, webPreferences: WebPreferences, cancel: () => void) {
	const bar = win.webContents;
	const view = new WebContentsView({ webPreferences });
	const auth = view.webContents;
	win.contentView.addChildView(view);
	function layout() {
		const { width, height: available } = win.contentView.getBounds();
		view.setBounds({ x: 0, y: height, width, height: Math.max(0, available - height) });
	}
	layout();
	win.contentView.on("bounds-changed", layout);
	// 站点错误页的 window.close() 只销毁认证视图。
	auth.once("destroyed", cancel);
	win.once("closed", () => {
		if (!auth.isDestroyed()) auth.close();
	});
	bar.setWindowOpenHandler(() => ({ action: "deny" }));
	bar.on("will-navigate", (event) => {
		event.preventDefault();
		if (event.url.startsWith("kit-cancel:")) cancel();
	});
	bar.on("before-input-event", (event, input) => {
		if ((input.meta || input.control) && ["+", "=", "-"].includes(input.key)) event.preventDefault();
	});
	for (const contents of [bar, auth]) {
		contents.on("before-input-event", (event, input) => {
			if (input.type !== "keyDown") return;
			if (input.key === "Escape") {
				event.preventDefault();
				cancel();
			} else if (input.key === "F6") {
				event.preventDefault();
				(contents === bar ? auth : bar).focus();
			}
		});
	}
	bar.on("render-process-gone", cancel);
	void bar.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(toolbar)}`).then(() => {
		if (!win.isDestroyed()) win.show();
	}, cancel);
	return auth;
}
