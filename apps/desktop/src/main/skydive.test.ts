import type { BrowserWindow } from "electron";
import { afterEach, expect, test, vi } from "vitest";
import { Skydive } from "./skydive.ts";
import { FrameUnavailable } from "./skydive-screen.ts";

const screen = vi.hoisted(() => ({
	execute: vi.fn(),
	stop: vi.fn(),
	dispose: vi.fn(),
	arm: vi.fn(),
	capture: vi.fn(),
	exists: vi.fn(() => true),
	name: "共享窗口",
	observe: async () => ({ data: "YWJj", width: 120, height: 100, time: Date.now(), x: 1, y: 1 }),
}));
const choose = vi.hoisted(() => vi.fn(async () => screen));
const approve = vi.hoisted(() => vi.fn(async () => ({ response: 1 })));
vi.mock("./skydive-screen.ts", () => ({
	supported: true,
	selectScreen: choose,
	FrameUnavailable: class extends Error {},
}));
vi.mock("./skydive-controls.ts", () => ({
	SkyControls: class {
		show() {}
		close() {}
	},
}));
vi.mock("electron", () => ({ dialog: { showMessageBox: approve } }));

afterEach(() => {
	vi.useRealTimers();
	vi.clearAllMocks();
});

async function sharing() {
	const send = vi.fn();
	const sky = new Skydive(
		() => ({ isDestroyed: () => false, webContents: { send, isDestroyed: () => false } }) as unknown as BrowserWindow,
	);
	await sky.request("s", { op: "select" });
	await sky.request("s", { op: "share" });
	return { sky, send };
}

test("远程桌面任务与手工任务使用同一授权，换目标后重新确认，取消的绑定不执行迟到的确认", async () => {
	const { sky } = await sharing();
	try {
		approve.mockResolvedValueOnce({ response: 0 });
		await expect(sky.remote("s", "task", "查看报表")).resolves.toMatchObject({ phase: "declined" });
		expect(approve).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ detail: "共享窗口\n查看报表" }));
		expect(screen.arm).not.toHaveBeenCalled();
		await sky.request("s", { op: "automatic", value: true });
		const task = sky.remote("s", "task", "按销售额排序");
		await vi.waitFor(() => expect(screen.arm).toHaveBeenCalledOnce());
		await sky.request("s", { op: "pause" });
		await expect(task).resolves.toMatchObject({ status: "paused" });
		expect(approve).toHaveBeenCalledTimes(2);
		const other = { ...screen, name: "另一窗口" };
		choose.mockResolvedValueOnce(other);
		await expect(sky.request("s", { op: "share" })).resolves.toMatchObject({ automatic: false });
		approve.mockResolvedValueOnce({ response: 0 });
		await expect(sky.request("s", { op: "task", text: "写入表格" })).resolves.toMatchObject({ phase: "declined" });
		expect(approve).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.objectContaining({ detail: "另一窗口\n写入表格" }),
		);
		const stale = sky.remote("s", "task", "导出");
		sky.stopRemote();
		await expect(stale).rejects.toThrow("授权已变化");
		expect(screen.arm).toHaveBeenCalledOnce();
	} finally {
		sky.close();
	}
});

test("撤回会话自动执行时，迟到的确认不会再授予操作权限", async () => {
	const { sky } = await sharing();
	try {
		const setting = sky.request("s", { op: "automatic", value: true });
		await sky.request("s", { op: "automatic", value: false });
		await expect(setting).resolves.toMatchObject({ automatic: false });
		approve.mockResolvedValueOnce({ response: 0 });
		await expect(sky.remote("s", "task", "核对数据")).resolves.toMatchObject({ phase: "declined" });
		expect(screen.arm).not.toHaveBeenCalled();
	} finally {
		sky.close();
	}
});

test("未开麦也可低频看屏，短暂遮挡保留授权，目标关闭后清空共享和自动执行并保留语音", async () => {
	vi.useFakeTimers();
	const { sky, send } = await sharing();
	const frame = () => sky.request("s", { op: "frame" });
	try {
		await sky.request("s", { op: "automatic", value: true });
		screen.capture.mockResolvedValueOnce({ data: "YWJj" }).mockRejectedValueOnce(new FrameUnavailable());
		expect(sky.micAllowed).toBe(false);
		await expect(frame()).resolves.toBe("YWJj");
		await expect(frame()).resolves.toBeUndefined();
		expect(screen.capture).toHaveBeenCalledOnce();
		vi.advanceTimersByTime(1000);
		await expect(frame()).resolves.toBeUndefined();
		expect(screen.capture).toHaveBeenCalledTimes(2);
		expect(sky.active).toBe(true);
		await sky.request("s", { op: "mic", value: true });
		screen.exists.mockReturnValueOnce(false);
		vi.advanceTimersByTime(1000);
		expect(sky.active).toBe(false);
		expect(sky.micAllowed).toBe(true);
		expect(send).toHaveBeenLastCalledWith("kit:sky-event", {
			session: "s",
			kind: "state",
			state: expect.objectContaining({ source: "", automatic: false }),
		});
		expect(vi.getTimerCount()).toBe(0);
		await expect(frame()).resolves.toBeUndefined();
		expect(screen.capture).toHaveBeenCalledTimes(2);
	} finally {
		sky.close();
	}
});

test("取帧期间直接关闭窗口，旧帧不发给模型，不结束独立语音", async () => {
	const { sky, send } = await sharing();
	try {
		await sky.request("s", { op: "mic", value: true });
		screen.capture.mockRejectedValueOnce(new Error("目标不存在"));
		screen.exists.mockReturnValueOnce(false);
		await expect(sky.request("s", { op: "frame" })).resolves.toBeUndefined();
		expect(sky.micAllowed).toBe(true);
		expect(send).toHaveBeenLastCalledWith(
			"kit:sky-event",
			expect.objectContaining({
				state: expect.objectContaining({ source: "", automatic: false }),
			}),
		);
	} finally {
		sky.close();
	}
});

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
	const cancelled: string[] = [];
	const states: string[] = [];
	const send = vi.fn((_channel: string, e: { kind: string; id: string; state: { phase: string } }) => {
		if (e.kind === "infer") inference.push(e.id);
		else if (e.kind === "infer_cancel") cancelled.push(e.id);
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
		await vi.waitFor(() => expect(inference.length).toBe(2));
		const before = inference.splice(0);
		screen.arm.mock.calls[0]![0]();
		expect(states.at(-1)).toBe("paused");
		expect(cancelled).toEqual(expect.arrayContaining(before));
		await sky.request("s", { op: "resume", id: task.id });
		await vi.waitFor(() => expect(inference.length).toBe(2));
		for (const id of before) await respond(id, { op: "click", x: 50, y: 10 });
		expect(screen.execute).not.toHaveBeenCalled();
		expect(screen.arm).toHaveBeenCalledTimes(2);
		await sky.request("other", { op: "select" });
		expect(cancelled).toEqual(expect.arrayContaining(inference));
		await expect(sky.request("s", { op: "frame" })).rejects.toThrow();
		expect(sky.active).toBe(false);
		expect(screen.execute).not.toHaveBeenCalled();
	} finally {
		sky.close();
	}
});
