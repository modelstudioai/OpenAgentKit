import type { BrowserWindow } from "electron";
import { afterEach, expect, test, vi } from "vitest";
import { DesktopTools } from "./local-tools.ts";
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

/** 真实执行循环，只有系统画面、用户授权和模型请求由测试响应。 */
async function desktopTask() {
	vi.useFakeTimers();
	const { sky, send } = await sharing();
	const settle = () => vi.advanceTimersByTimeAsync(0);
	const last = (kind: string, slow = false) =>
		send.mock.calls.findLast(
			([, e]) => e.kind === kind && (kind !== "infer" || e.payload.enable_thinking === slow),
		)![1];
	const state = () => last("state").state as { id: string; phase: string; summary: string; control: number };
	const answer = async (slow: boolean, decision: object) => {
		await sky.request("s", {
			op: "answer",
			id: last("infer", slow).id,
			value: { message: { content: JSON.stringify(decision) } },
		});
		await settle();
	};
	const report = async (outcome: string, text: string) => {
		await settle();
		await answer(false, { op: "check" });
		expect(state().phase).toBe("checking");
		await answer(true, { op: "report", outcome, text });
		expect(state()).toMatchObject({ phase: outcome, summary: text });
	};
	const history = (slow: boolean) => JSON.stringify(last("infer", slow).payload.messages);
	return { sky, state, history, report, settle, latestInference: (slow: boolean) => last("infer", slow).id };
}

test("同一任务二次接管后，上一次的继续和调整指令不能恢复操作", async () => {
	const { sky, state, settle } = await desktopTask();
	try {
		await sky.request("s", { op: "task", text: "读取报表" });
		await settle();
		screen.arm.mock.calls[0]![0]();
		const { id, control } = state();
		await sky.request("s", { op: "resume", id, control });
		await settle();
		screen.arm.mock.calls[1]![0]();
		for (const op of ["resume", "steer"]) {
			await expect(sky.request("s", { op, id, control, text: "继续" })).rejects.toThrow("接管状态");
		}
		expect(state().phase).toBe("paused");
		expect(screen.arm).toHaveBeenCalledTimes(2);
		await sky.request("s", { op: "resume", id, control: state().control });
		expect(screen.arm).toHaveBeenCalledTimes(3);
	} finally {
		sky.close();
	}
});

test("超长桌面目标与调整整条拒绝，不能先截断再自动执行", async () => {
	const { sky, state, settle } = await desktopTask();
	const text = "报".repeat(3000) + "请仅查看，切勿修改";
	try {
		await sky.request("s", { op: "automatic", value: true });
		await expect(sky.request("s", { op: "task", text })).rejects.toThrow("3000");
		await expect(sky.remote("s", "task", text)).rejects.toThrow("3000");
		expect(screen.arm).not.toHaveBeenCalled();
		await sky.request("s", { op: "task", text: "读".repeat(3000) });
		await settle();
		await sky.request("s", { op: "pause" });
		await expect(sky.request("s", { op: "steer", id: state().id, text })).rejects.toThrow("3000");
		expect(state().phase).toBe("paused");
		expect(screen.arm).toHaveBeenCalledOnce();
	} finally {
		sky.close();
	}
});

test("确认中的委派独占取消票据，旧弹窗和迟到取消均不能影响下一项任务", async () => {
	const { sky, state, settle } = await desktopTask();
	let allow!: () => void;
	approve.mockReturnValueOnce(
		new Promise((resolve) => {
			allow = () => resolve({ response: 1 });
		}),
	);
	try {
		const first = sky.remote("s", "task", "任务一", 1);
		await expect(sky.remote("s", "task", "任务二", 2)).rejects.toThrow("当前任务");
		sky.stopRemote(1);
		const next = sky.remote("s", "task", "任务三", 3);
		sky.stopRemote(1);
		allow();
		await expect(first).rejects.toThrow("授权已变化");
		await settle();
		expect(screen.arm).toHaveBeenCalledOnce();
		sky.stopRemote(3);
		await vi.advanceTimersByTimeAsync(200);
		await expect(next).resolves.toMatchObject({ task_id: state().id, status: "cancelled" });
	} finally {
		sky.close();
	}
});

test("重连后 Worker 从头编号，旧弹窗关闭不能释放新绑定同号票据", async () => {
	const { sky } = await desktopTask();
	const approvals: (() => void)[] = [];
	const wait = () =>
		new Promise<{ response: number }>((resolve) => {
			approvals.push(() => resolve({ response: 1 }));
		});
	approve.mockImplementationOnce(wait).mockImplementationOnce(wait);
	try {
		const old = sky.remote("s", "task", "旧任务", 1);
		sky.stopRemote("disconnect");
		const next = sky.remote("s", "task", "新任务", 1);
		approvals[0]!();
		await expect(old).rejects.toThrow("授权已变化");
		sky.stopRemote(1);
		approvals[1]!();
		await expect(next).rejects.toThrow("授权已变化");
		expect(screen.arm).not.toHaveBeenCalled();
	} finally {
		sky.close();
	}
});

test("委派取消只认启动该任务的票据，查询和另一项启动失败的票据不能接管取消权", async () => {
	const { sky, state, settle } = await desktopTask();
	try {
		const task = sky.remote("s", "task", "核对报表", 7);
		await settle();
		await sky.request("s", { op: "pause" });
		await vi.advanceTimersByTimeAsync(200);
		const { id, control } = state();
		await expect(task).resolves.toMatchObject({ task_id: id, status: "paused" });
		await sky.request("s", { op: "resume", id, control });
		await settle();
		await sky.remote("s", "status", id, 8);
		await expect(sky.remote("s", "task", "另一个任务", 9)).rejects.toThrow("当前任务");
		const active = state();
		for (const ticket of [6, 8, 9]) sky.stopRemote(ticket);
		expect(state()).toEqual(active);
		sky.stopRemote(7);
		expect(state()).toMatchObject({ id, phase: "cancelled" });
		const stopped = state();
		sky.stopRemote(7);
		expect(state()).toEqual(stopped);
	} finally {
		sky.close();
	}
});

test.each(["cancel", "disconnect"] as const)("委派选窗期间 %s，迟到窗口直接释放，不开始共享", async (reason) => {
	const { sky, send } = await sharing();
	try {
		await sky.request("s", { op: "unshare" });
		const pending = sky.remote("s", "task", "查看图表");
		sky.stopRemote(reason);
		await expect(pending).resolves.toMatchObject({ phase: "declined" });
		expect(sky.active).toBe(false);
		expect(screen.dispose).toHaveBeenCalledTimes(2);
		expect(screen.arm).not.toHaveBeenCalled();
		expect(send.mock.calls.at(-1)?.[1].state.source).toBe("");
	} finally {
		sky.close();
	}
});

test("等待澄清时只接受原任务的明确回答，确认后两个模型都保留原目标和问题，受阻后不能继续", async () => {
	const { sky, state, history, report, settle } = await desktopTask();
	try {
		await sky.request("s", { op: "automatic", value: true });
		const pending = sky.remote("s", "task", "查看区域报表");
		await report("needs_input", "选 A 还是 B？");
		const { id } = state();
		await vi.advanceTimersByTimeAsync(200);
		await expect(pending).resolves.toEqual({ task_id: id, status: "needs_input", summary: "选 A 还是 B？" });
		await sky.request("s", { op: "resume", id });
		await expect(sky.request("s", { op: "task", text: "其他目标" })).rejects.toThrow();
		await expect(sky.request("s", { op: "steer", id: "其他任务", text: "选 B" })).rejects.toThrow();
		expect(approve).toHaveBeenCalledOnce();
		const reply = () => sky.request("s", { op: "steer", id, text: "选 B" });
		approve.mockResolvedValueOnce({ response: 0 });
		await expect(reply()).rejects.toThrow();
		expect(state().phase).toBe("needs_input");
		expect(screen.arm).toHaveBeenCalledOnce();
		await reply();
		expect(approve).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.objectContaining({ detail: "共享窗口\n选 A 还是 B？\n选 B" }),
		);
		await settle();
		expect(state().id).toBe(id);
		for (const slow of [true, false]) expect(history(slow)).toMatch(/查看区域报表.*选 A 还是 B？.*选 B/);
		await report("blocked", "无法查看报表");
		await expect(reply()).rejects.toThrow();
		await expect(sky.remote("s", "status", id)).resolves.toMatchObject({ status: "blocked" });
		await sky.request("s", { op: "task", text: "其他目标" });
		await settle();
		expect(history(false)).not.toContain("查看区域报表");
	} finally {
		sky.close();
	}
});

test("接管调整在确认后再次检查共享窗口，不能沿用已失效的授权", async () => {
	const { sky, state, settle } = await desktopTask();
	try {
		await sky.request("s", { op: "task", text: "查看报表" });
		await settle();
		screen.arm.mock.calls[0]![0]();
		const { id } = state();
		approve.mockImplementationOnce(async () => {
			screen.exists.mockReturnValueOnce(false);
			return { response: 1 };
		});
		await expect(sky.request("s", { op: "steer", id, text: "选 B" })).rejects.toThrow("共享范围");
		expect(approve).toHaveBeenCalledTimes(2);
		expect(screen.arm).toHaveBeenCalledOnce();
		expect(sky.active).toBe(false);
	} finally {
		sky.close();
	}
});

test("委派 A 被接管并调整后完成，手动任务 B 不覆盖 A，也不接受 A 的取消和调整", async () => {
	const { sky, state, report, settle } = await desktopTask();
	try {
		const pending = sky.remote("s", "task", "查看报表");
		await settle();
		const { id } = state();
		screen.arm.mock.calls[0]![0]();
		await vi.advanceTimersByTimeAsync(200);
		await expect(pending).resolves.toMatchObject({
			task_id: id,
			status: "paused",
			summary: expect.stringContaining("接管"),
		});
		await sky.request("s", { op: "steer", id, text: "选 B" });
		expect(approve).toHaveBeenCalledTimes(2);
		await report("completed", "B 已选中");
		await sky.request("s", { op: "task", text: "打开另一份报表" });
		await settle();
		const before = state();
		expect(before.id).not.toBe(id);
		sky.stopRemote("cancel");
		await expect(sky.remote("s", "status", id)).resolves.toEqual({
			task_id: id,
			status: "completed",
			summary: "B 已选中",
		});
		await expect(sky.remote("s", "status", before.id)).rejects.toThrow();
		await expect(sky.remote("s", "cancel", id)).rejects.toThrow();
		await expect(sky.request("s", { op: "steer", id, text: "选 A" })).rejects.toThrow();
		sky.stopRemote();
		await expect(sky.remote("s", "status", id)).rejects.toThrow();
		expect(state()).toEqual(before);
	} finally {
		sky.close();
	}
});

test("委派按原 ID 等待回执，终态摘要限量限时，换目标与结束协作后失效", async () => {
	const { sky, state, report } = await desktopTask();
	try {
		const complete = async () => {
			const pending = sky.remote("s", "task", "查看报表");
			await report("completed", "报表已打开");
			const { id } = state();
			return { pending, id };
		};
		const first = await complete();
		const second = await complete();
		await vi.advanceTimersByTimeAsync(200);
		await expect(first.pending).resolves.toMatchObject({ task_id: first.id, status: "completed" });
		await expect(second.pending).resolves.toMatchObject({ task_id: second.id, status: "completed" });
		for (let i = 0; i < 15; i++) {
			const { pending } = await complete();
			await vi.advanceTimersByTimeAsync(200);
			await pending;
		}
		const lookup = (id: string) => sky.remote("s", "status", id);
		await expect(lookup(first.id)).rejects.toThrow();
		await expect(lookup(second.id)).resolves.toMatchObject({ status: "completed" });
		await vi.advanceTimersByTimeAsync(600_000);
		await expect(lookup(second.id)).rejects.toThrow();
		for (const op of ["share", "reset"]) {
			const { pending, id } = await complete();
			await vi.advanceTimersByTimeAsync(200);
			await pending;
			await sky.request("s", { op });
			await expect(lookup(id)).rejects.toThrow();
		}
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		sky.close();
	}
});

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

test("断开再连接 MA 委派后重新按任务确认，取消单个回合不撤销当前目标的自动授权", async () => {
	const { sky, send } = await sharing();
	const tools = new DesktopTools(
		"https://example.invalid",
		() => {
			throw Error("此处不启动 Worker");
		},
		async () => undefined,
		{
			workspace: () => "",
			run: (id, kind, text) => sky.remote(id, kind, text),
			stop: (reason) => sky.stopRemote(reason),
		},
	);
	const state = () => send.mock.calls.findLast(([, e]) => e.kind === "state")![1].state;
	try {
		await tools.request({ op: "skydive" });
		await sky.request("s", { op: "automatic", value: true });
		const enabled = state();
		sky.stopRemote("cancel");
		expect(state()).toEqual(enabled);
		expect(enabled.automatic).toBe(true);
		await tools.request({ op: "disconnect" });
		expect(state()).toMatchObject({ automatic: false, source: screen.name });
		expect(state().control).not.toBe(enabled.control);
		await expect(sky.request("s", { op: "automatic", value: true, control: enabled.control })).rejects.toThrow(
			"接管状态",
		);
		await tools.request({ op: "skydive" });
		approve.mockResolvedValueOnce({ response: 0 });
		await expect(sky.remote("s", "task", "查看报表")).resolves.toEqual({ phase: "declined" });
		expect(approve).toHaveBeenCalledTimes(2);
		expect(approve).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.objectContaining({ detail: "共享窗口\n查看报表" }),
		);
		expect(screen.arm).not.toHaveBeenCalled();
	} finally {
		tools.close();
		sky.close();
	}
});

test("断开委派时仍未完成的自动授权确认不能在新绑定生效", async () => {
	const { sky } = await sharing();
	let allow!: () => void;
	approve.mockReturnValueOnce(
		new Promise((resolve) => {
			allow = () => resolve({ response: 1 });
		}),
	);
	try {
		const old = sky.request("s", { op: "automatic", value: true });
		sky.stopRemote("disconnect");
		allow();
		await expect(old).resolves.toMatchObject({ automatic: false });
		approve.mockResolvedValueOnce({ response: 0 });
		await expect(sky.request("s", { op: "task", text: "打开表格" })).resolves.toMatchObject({ phase: "declined" });
		expect(screen.arm).not.toHaveBeenCalled();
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

test("交还后忽略旧执行器的暂停，当前观察发现窗口已关闭立即撤销授权并保留语音", async () => {
	const { sky, state, settle } = await desktopTask();
	try {
		await sky.request("s", { op: "mic", value: true });
		await sky.request("s", { op: "automatic", value: true });
		await sky.request("s", { op: "task", text: "读取报表" });
		await settle();
		const pause = screen.arm.mock.calls[0]![0];
		pause("窗口不可见");
		expect(state()).toMatchObject({ phase: "paused", automatic: true, summary: "窗口不可见" });
		await sky.request("s", { op: "resume", id: state().id, control: state().control });
		await settle();
		pause("旧观察");
		expect(state().phase).toBe("observing");
		screen.exists.mockReturnValueOnce(false);
		screen.arm.mock.calls[1]![0]("窗口不可见");
		expect(state()).toMatchObject({ phase: "idle", source: "", automatic: false });
		expect(sky.micAllowed).toBe(true);
		expect(sky.active).toBe(false);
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

test("MA 启动时辅助功能不可用，返回可查询的任务号与安全摘要，手工启动仍提示失败", async () => {
	const { sky, state } = await desktopTask();
	const denied = () => {
		throw Error("private-native-error");
	};
	try {
		screen.arm.mockImplementationOnce(denied);
		const receipt = await sky.remote("s", "task", "只读天气");
		expect(receipt).toMatchObject({
			status: "failed",
			task_id: state().id,
			summary: "请检查辅助功能权限和当前共享目标",
		});
		expect(JSON.stringify(receipt)).not.toContain("private-native-error");
		await expect(sky.remote("s", "status", state().id)).resolves.toEqual(receipt);
		screen.arm.mockImplementationOnce(denied);
		await expect(sky.request("s", { op: "task", text: "只读天气" })).rejects.toThrow();
		expect(screen.execute).not.toHaveBeenCalled();
	} finally {
		sky.close();
	}
});

test("视觉模型无法解析时面板与 MA 保留失败阶段，不回显原始内容", async () => {
	const { sky, state, settle, latestInference } = await desktopTask();
	try {
		const pending = sky.remote("s", "task", "只读天气");
		await settle();
		await sky.request("s", {
			op: "answer",
			id: latestInference(false),
			value: { message: { content: "private-raw-data" } },
		});
		await vi.advanceTimersByTimeAsync(210);
		expect(state().phase).toBe("failed");
		expect(state().summary).toContain("格式无效");
		expect(state().summary).not.toContain("private-raw-data");
		await expect(pending).resolves.toMatchObject({ status: "failed", summary: state().summary });
	} finally {
		sky.close();
	}
});

test("暂停时面板和 MA 状态查询都包含真实原因，恢复后不显示旧原因", async () => {
	const { sky, state, settle } = await desktopTask();
	try {
		const work = sky.remote("s", "task", "查看天气");
		await settle();
		const id = state().id;
		screen.arm.mock.calls[0]![0]("无法确认键盘焦点");
		await vi.advanceTimersByTimeAsync(200);
		expect(await work).toMatchObject({ status: "paused", summary: "无法确认键盘焦点" });
		expect(await sky.remote("s", "status", id)).toMatchObject({ summary: "无法确认键盘焦点" });
		await sky.request("s", { op: "resume", id });
		await settle();
		expect(state().summary).not.toContain("无法确认键盘焦点");
	} finally {
		sky.close();
	}
});
