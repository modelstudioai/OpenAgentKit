import { type BrowserWindow, WebContentsView, type WebPreferences } from "electron";

const size = 36;
const cancelPage = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action kit-cancel:">
<style>
  :root { color-scheme: light dark }
  body { margin: 0; overflow: hidden }
  button { display: grid; place-items: center; width: 100vw; height: 100vh; padding: 0; cursor: pointer;
    color: light-dark(#35383e, #f5f5f5); background: light-dark(#f5f6f8, #33363b);
    border: 1px solid light-dark(#d8dbe0, #64676b); border-radius: 50%; outline: none }
  button:hover { background: light-dark(#e2e5ea, #50545a) }
  button:focus { outline: 2px solid Highlight; outline-offset: -3px }
</style>
<form action="kit-cancel:/">
<button aria-label="取消登录" aria-keyshortcuts="Escape">
<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
<path d="M3 3L13 13M13 3L3 13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
</svg></button></form></html>`;

/** 认证页铺满子窗。仅右上角的圆形按钮使用独立的本地视图，不继承站点 preload。 */
export function attachLoginView(win: BrowserWindow, webPreferences: WebPreferences, cancel: () => void) {
	const view = new WebContentsView({ webPreferences });
	const auth = view.webContents;
	const control = new WebContentsView({
		webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
	});
	const button = control.webContents;
	control.setBackgroundColor("#00000000");
	control.setBorderRadius(size / 2);
	win.contentView.addChildView(view);
	win.contentView.addChildView(control);
	function layout() {
		const { width, height } = win.contentView.getBounds();
		view.setBounds({ x: 0, y: 0, width, height });
		control.setBounds({ x: width - size - 20, y: 8, width: size, height: size });
	}
	layout();
	win.contentView.on("bounds-changed", layout);
	win.once("closed", () => {
		for (const contents of [auth, button]) {
			if (!contents.isDestroyed()) contents.close();
		}
	});
	button.setWindowOpenHandler(() => ({ action: "deny" }));
	button.on("will-navigate", (event) => {
		event.preventDefault();
		if (event.url.startsWith("kit-cancel:")) cancel();
	});
	button.on("before-input-event", (event, input) => {
		if ((input.meta || input.control) && ["+", "=", "-"].includes(input.key)) event.preventDefault();
		if (input.type === "keyDown" && ["Enter", " "].includes(input.key)) {
			event.preventDefault();
			cancel();
		}
	});
	auth.once("destroyed", cancel);
	button.once("destroyed", cancel);
	function switchFocus(fromButton: boolean) {
		if (fromButton) return auth.focus();
		button.focus();
		// 仅聚焦本地按钮，避免 autofocus 在首屏抢走认证页焦点。
		void button.executeJavaScript("document.querySelector('button').focus()").catch(cancel);
	}
	for (const contents of [win.webContents, button, auth]) {
		contents.on("before-input-event", (event, input) => {
			if (input.type !== "keyDown") return;
			if (input.key === "Escape") {
				event.preventDefault();
				cancel();
				return;
			}
			if (input.key !== "F6") return;
			event.preventDefault();
			if (input.isAutoRepeat) return;
			switchFocus(contents === button);
		});
	}
	button.on("render-process-gone", cancel);
	void button.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(cancelPage)}`).then(() => {
		if (win.isDestroyed()) return;
		win.show();
		auth.focus();
	}, cancel);
	return auth;
}
