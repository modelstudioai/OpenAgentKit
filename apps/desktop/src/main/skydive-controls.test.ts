import { expect, it, vi } from "vitest";
import { SkyControls } from "./skydive-controls.ts";

const windows = vi.hoisted(() => {
	function deferred() {
		let resolve!: () => void;
		let reject!: (error: Error) => void;
		const promise = new Promise<void>((ok, fail) => {
			resolve = ok;
			reject = fail;
		});
		return { promise, resolve, reject };
	}
	class Bar {
		destroyed = false;
		shown = 0;
		webContents = { on: vi.fn(), setWindowOpenHandler: vi.fn() };
		setVisibleOnAllWorkspaces = vi.fn();
		setContentProtection = vi.fn();
		loads: ReturnType<typeof deferred>[] = [];
		constructor() {
			bars.push(this);
		}
		isDestroyed() {
			return this.destroyed;
		}
		destroy() {
			this.destroyed = true;
		}
		showInactive() {
			this.shown++;
		}
		loadURL() {
			const loading = deferred();
			this.loads.push(loading);
			return loading.promise;
		}
	}
	const bars: Bar[] = [];
	return { Bar, bars };
});

vi.mock("electron", () => ({
	BrowserWindow: windows.Bar,
	screen: {
		getCursorScreenPoint: () => ({}),
		getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1000 } }),
	},
}));

it.each(["abort", "resolve"])("切到接管状态后忽略旧页面迟到的 %s", async (mode) => {
	const controls = new SkyControls(vi.fn());
	controls.show("running", true, true);
	const bar = windows.bars.at(-1)!;
	controls.show("paused", true, true);
	if (mode === "abort") bar.loads[0]!.reject(Error("ERR_ABORTED"));
	else bar.loads[0]!.resolve();
	await new Promise<void>((resolve) => setImmediate(resolve));
	expect(bar.destroyed).toBe(false);
	expect(bar.shown).toBe(0);
	bar.loads[1]!.resolve();
	await bar.loads[1]!.promise;
	expect(bar.shown).toBe(1);
	// 最新导航出错仍须关闭旧画面，避免留下与当前任务不符的按钮。
	controls.show("running", true, true);
	bar.loads[2]!.reject(Error("load failed"));
	await new Promise<void>((resolve) => setImmediate(resolve));
	expect(bar.destroyed).toBe(true);
});
