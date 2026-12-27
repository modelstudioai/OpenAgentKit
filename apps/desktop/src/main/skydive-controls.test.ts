import type { BrowserWindow } from "electron";
import { expect, it, vi } from "vitest";
import { Skydive } from "./skydive.ts";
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
		loads: (ReturnType<typeof deferred> & { html: string })[] = [];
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
		loadURL(url: string) {
			const loading = deferred();
			this.loads.push({ ...loading, html: decodeURIComponent(url) });
			return loading.promise;
		}
		link(label: string) {
			const html = this.loads.at(-1)!.html;
			return Array.from(html.matchAll(/href="([^"]+)">([^<]+)/g)).find(([, , text]) => text === label)![1]!;
		}
		click(url: string) {
			const navigate = this.webContents.on.mock.calls.find(([kind]) => kind === "will-navigate")![1];
			const preventDefault = vi.fn();
			navigate({ url, preventDefault });
			expect(preventDefault).toHaveBeenCalledOnce();
		}
		async finish() {
			const current = this.loads.at(-1)!;
			current.resolve();
			await current.promise;
		}
		async abort() {
			const current = this.loads.at(-1)!;
			current.reject(Object.assign(Error("导航被打断"), { code: "ERR_ABORTED" }));
			await current.promise.catch(() => {});
			await new Promise<void>((resolve) => setImmediate(resolve));
		}
	}
	const bars: Bar[] = [];
	return { Bar, bars };
});

vi.mock("electron", () => ({
	BrowserWindow: windows.Bar,
	dialog: { showMessageBox: async () => ({ response: 1 }) },
	screen: {
		getCursorScreenPoint: () => ({}),
		getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1000 } }),
	},
}));

const target = vi.hoisted(() => ({
	name: "共享窗口",
	arm: vi.fn(),
	stop: vi.fn(),
	dispose: vi.fn(),
	exists: () => true,
	observe: async () => ({ data: "YWJj", width: 120, height: 100, time: Date.now(), x: 1, y: 1 }),
}));
vi.mock("./skydive-screen.ts", () => ({ supported: true, selectScreen: async () => target }));

it("旧浮栏不能继续第二次接管或暂停新任务，当前页的按钮仍有效", async () => {
	vi.useFakeTimers();
	const send = vi.fn();
	const sky = new Skydive(
		() => ({ isDestroyed: () => false, webContents: { send, isDestroyed: () => false } }) as unknown as BrowserWindow,
	);
	const state = () => send.mock.calls.findLast(([, e]) => e.kind === "state")![1].state;
	const resumes = () => send.mock.calls.filter(([, e]) => e.kind === "resume").map(([, e]) => e);
	try {
		await sky.request("s", { op: "select" });
		await sky.request("s", { op: "share" });
		await sky.request("s", { op: "task", text: "查看报表" });
		await vi.advanceTimersByTimeAsync(0);
		const bar = windows.bars.at(-1)!;
		target.arm.mock.calls[0]![0]();
		await bar.finish();
		const oldResume = bar.link("交给 Agent");
		await sky.request("s", { op: "resume", id: state().id, control: state().control });
		await vi.advanceTimersByTimeAsync(0);
		target.arm.mock.calls[1]![0]();
		bar.click(oldResume);
		expect(resumes()).toEqual([]);
		expect(state().phase).toBe("paused");
		await bar.finish();
		bar.click(oldResume);
		// 同一暂停任务只更新授权，按钮文案不变，也须更新控制代次。
		const pausedResume = bar.link("交给 Agent");
		await sky.request("s", { op: "automatic", value: true });
		await bar.finish();
		bar.click(pausedResume);
		bar.click(bar.link("交给 Agent"));
		const { id, control } = state();
		expect(resumes()).toEqual([{ kind: "resume", session: "s", id, control }]);
		await sky.request("s", { op: "resume", id, control });
		await vi.advanceTimersByTimeAsync(0);
		expect(target.arm).toHaveBeenCalledTimes(3);
		await bar.finish();
		const oldPause = bar.link("我来接管");
		const oldEnd = bar.link("结束");
		await sky.request("s", { op: "cancel", id });
		await sky.request("s", { op: "task", text: "查看另一份报表" });
		await vi.advanceTimersByTimeAsync(0);
		await bar.finish();
		const next = state();
		expect(next.id).not.toBe(id);
		bar.click(oldPause);
		bar.click(oldEnd);
		expect(state()).toEqual(next);
		bar.click(bar.link("我来接管"));
		expect(state()).toMatchObject({ id: next.id, phase: "paused" });
	} finally {
		sky.close();
		vi.useRealTimers();
	}
});

it.each(["abort", "resolve"])("切到接管状态后忽略旧页面迟到的 %s", async (mode) => {
	const controls = new SkyControls(vi.fn());
	const running = { phase: "running", id: "a", control: 1 };
	controls.show(running, true, true);
	const bar = windows.bars.at(-1)!;
	controls.show({ ...running, phase: "paused", control: 2 }, true, true);
	if (mode === "abort") bar.loads[0]!.reject(Error("ERR_ABORTED"));
	else bar.loads[0]!.resolve();
	await new Promise<void>((resolve) => setImmediate(resolve));
	expect(bar.destroyed).toBe(false);
	expect(bar.shown).toBe(0);
	bar.loads[1]!.resolve();
	await bar.loads[1]!.promise;
	expect(bar.shown).toBe(1);
	// 最新导航出错仍须关闭旧画面，避免留下与当前任务不符的按钮。
	controls.show({ ...running, control: 3 }, true, true);
	bar.loads[2]!.reject(Error("load failed"));
	await new Promise<void>((resolve) => setImmediate(resolve));
	expect(bar.destroyed).toBe(true);
});

it("同一接管更新麦克风时旧页失效，导航失败后可按原状态重建", async () => {
	const act = vi.fn();
	const controls = new SkyControls(act);
	const paused = { phase: "paused", id: "a", control: 2 };
	controls.show(paused, true, true);
	const bar = windows.bars.at(-1)!;
	await bar.finish();
	const old = bar.link("交给 Agent");
	controls.show(paused, false, true);
	bar.click(old);
	bar.click(bar.link("交给 Agent"));
	await bar.finish();
	bar.click(old);
	expect(act).not.toHaveBeenCalled();
	controls.show(paused, true, true);
	bar.loads.at(-1)!.reject(Error("load failed"));
	await new Promise<void>((resolve) => setImmediate(resolve));
	controls.show(paused, true, true);
	const current = windows.bars.at(-1)!;
	expect(current).not.toBe(bar);
	await current.finish();
	bar.click(bar.link("交给 Agent"));
	current.click(old);
	current.click(current.link("交给 Agent"));
	expect(act).toHaveBeenCalledExactlyOnceWith("resume", { id: "a", control: 2 });
	controls.close();
});

it("旧点击打断最新页面时只重载一次本地浮栏，重载前后的旧链接均无效", async () => {
	const act = vi.fn();
	const controls = new SkyControls(act);
	const paused = { phase: "paused", id: "a", control: 5 };
	controls.show(paused, false, true);
	const bar = windows.bars.at(-1)!;
	await bar.finish();
	const previous = bar.link("交给 Agent");
	controls.show({ ...paused, control: 7 }, false, true);
	const interrupted = bar.link("交给 Agent");
	await bar.abort();
	expect(bar.destroyed).toBe(false);
	expect(bar.loads).toHaveLength(3);
	bar.click(previous);
	await bar.finish();
	bar.click(previous);
	bar.click(interrupted);
	bar.click(bar.link("交给 Agent"));
	expect(act).toHaveBeenCalledExactlyOnceWith("resume", { id: "a", control: 7 });
	controls.show({ ...paused, control: 9 }, false, true);
	await bar.abort();
	await bar.abort();
	expect(bar.loads).toHaveLength(5);
	expect(bar.destroyed).toBe(true);
});
