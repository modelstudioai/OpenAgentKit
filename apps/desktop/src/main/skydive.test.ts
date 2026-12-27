import type { BrowserWindow } from "electron";
import { expect, test, vi } from "vitest";
import { Skydive } from "./skydive.ts";

const screen = vi.hoisted(() => ({
	execute: vi.fn(),
	stop: vi.fn(),
	dispose: vi.fn(),
	arm: vi.fn(),
	capture: vi.fn(),
	name: "共享窗口",
	observe: async () => ({ data: "YWJj", width: 120, height: 100, time: Date.now(), x: 1, y: 1 }),
}));
vi.mock("./skydive-screen.ts", () => ({ supported: true, selectScreen: async () => screen }));
vi.mock("./skydive-controls.ts", () => ({
	SkyControls: class {
		show() {}
		close() {}
	},
}));
vi.mock("electron", () => ({ dialog: { showMessageBox: async () => ({ response: 1 }) } }));
test("结束协作时最后一个窗口事件必须清除旧的共享来源", async () => {
	const send = vi.fn();
	const sky = new Skydive(
		() => ({ isDestroyed: () => false, webContents: { send, isDestroyed: () => false } }) as unknown as BrowserWindow,
	);
	await sky.request("s", { op: "select" });
	await sky.request("s", { op: "share" });
	await sky.request("s", { op: "mic", value: true });
	let cancelFrame!: () => void;
	screen.capture.mockReturnValueOnce(
		new Promise<never>((_, reject) => {
			cancelFrame = () => reject(new Error("共享目标不可见"));
		}),
	);
	const pending = sky.request("s", { op: "frame" });
	expect(screen.capture).toHaveBeenCalledOnce();
	await sky.request("s", { op: "mic", value: false });
	const state = await sky.request("s", { op: "reset" });
	cancelFrame();
	await expect(pending).resolves.toBeUndefined();
	expect(state).toMatchObject({ source: "", phase: "idle" });
	expect(send).toHaveBeenLastCalledWith("kit:sky-event", { session: "s", kind: "state", state });
});

test("真实 Skydive 循环：接管丢弃迟到动作，明确恢复后重新看屏，切换会话撤销共享", async () => {
	const inference: string[] = [];
	const states: string[] = [];
	const send = vi.fn((_channel: string, e: { kind: string; id: string; state: { phase: string } }) => {
		if (e.kind === "infer") inference.push(e.id);
		else if (e.state) states.push(e.state.phase);
	});
	const sky = new Skydive(
		() => ({ isDestroyed: () => false, webContents: { send, isDestroyed: () => false } }) as unknown as BrowserWindow,
	);
	const respond = (id: string, action: unknown) =>
		sky.request("s", { op: "answer", id, value: { message: { content: JSON.stringify(action) } } });
	try {
		await sky.request("s", { op: "select" });
		await sky.request("s", { op: "share" });
		const task = (await sky.request("s", { op: "task", text: "选择华东区" })) as { phase: string; id?: string };
		expect(task.id).toBeTruthy();
		await vi.waitFor(() => expect(inference.length).toBeGreaterThan(0));
		const before = inference.splice(0);
		screen.arm.mock.calls[0]![0]();
		expect(states.at(-1)).toBe("paused");
		for (const id of before) await respond(id, { op: "click", x: 50, y: 10 });
		expect(screen.execute).not.toHaveBeenCalled();
		await sky.request("s", { op: "resume", id: task.id });
		await vi.waitFor(() => expect(inference.length).toBeGreaterThan(0));
		expect(screen.arm).toHaveBeenCalledTimes(2);
		await sky.request("other", { op: "select" });
		await expect(sky.request("s", { op: "frame" })).rejects.toThrow();
		expect(sky.active).toBe(false);
		expect(screen.execute).not.toHaveBeenCalled();
	} finally {
		sky.close();
	}
});
