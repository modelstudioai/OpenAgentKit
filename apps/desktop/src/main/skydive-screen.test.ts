import { describe, expect, test, vi } from "vitest";
import { FrameUnavailable, MacScreen } from "./skydive-screen.ts";

const sources = vi.hoisted(() => vi.fn<() => Promise<unknown[]>>());
vi.mock("electron", () => ({
	desktopCapturer: { getSources: sources },
	screen: {
		getCursorScreenPoint: () => ({ x: 10, y: 10 }),
		getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 100, height: 100 } }],
	},
	systemPreferences: { isTrustedAccessibilityClient: () => true },
}));

function windowTarget(source = "window:1:0") {
	const bounds: [number, number, number, number] = [0, 0, 100, 100];
	const frame = { width: 100, height: 100, data: "QUJD", time: 1, x: 10, y: 10, bounds };
	const events: (string | number)[][] = [];
	const visible = vi.fn(() => true);
	const hit = vi.fn((x: number) => x < 100);
	const focus = vi.fn<(id: number) => typeof bounds | null>(() => bounds);
	const watch = vi.fn(() => 1);
	const keyboardTarget = vi.fn<() => string | { readonly id: string } | null>(() => "编辑框");
	const post = Object.assign(
		(op: number, ...args: (string | number)[]) => {
			if (op > 0) events.push([op, ...args]);
			return true;
		},
		{
			bounds: (id: number, ...point: number[]) => {
				if (!visible()) return null;
				if (point.length === 1 && point[0] === 0) return focus(id);
				return point.length === 2 && !hit(point[0]!) ? null : ([...bounds] as typeof bounds);
			},
			windowExists: () => true,
			keyboardTarget,
			watch,
		},
	);
	const target = new MacScreen(source, "1", "测试窗口", post);
	const capture = vi.spyOn(target, "capture").mockResolvedValue(frame);
	const pause = vi.fn(() => target.stop());
	async function start() {
		target.arm(pause);
		return target.observe();
	}
	const takeOver = () => pause();
	return { target, start, events, hit, pause, capture, frame, takeOver, watch, keyboardTarget, focus, visible };
}

const drag = { op: "drag", x: 10, y: 10, to_x: 80, to_y: 10 };

test("屏幕采集本身不请求辅助功能，执行后只认原窗口，接管保留身份而结束共享释放", () => {
	const identity = {};
	let present = true;
	const identifyWindow = vi.fn(() => identity);
	const post = Object.assign(() => true, {
		bounds: () => null,
		identifyWindow,
		windowExists: (id: number, original?: object) => id === 42 && present && original === identity,
	});
	const target = new MacScreen("window:42:0", "", "测试", post);
	try {
		expect(identifyWindow).not.toHaveBeenCalled();
		target.arm(vi.fn());
		target.stop();
		expect(target.exists()).toBe(true);
		target.arm(vi.fn());
		expect(identifyWindow).toHaveBeenCalledExactlyOnceWith(42);
		present = false;
		expect(target.exists()).toBe(false);
	} finally {
		target.dispose();
	}
	present = true;
	expect(target.exists()).toBe(false);
});

test("拖动途中目标被遮挡，只在最后成功移动的位置释放一次", async () => {
	const { target, start, events, hit, pause } = windowTarget();
	try {
		await start();
		hit.mockImplementation((x) => x < 24);
		await expect(target.execute(drag)).rejects.toThrow("目标已变化");
		expect(pause).toHaveBeenCalledOnce();
		expect(events).toEqual([
			[1, 10, 10],
			[2, 10, 10, 0, 1],
			[4, 17, 10, 0, 1],
			[3, 17, 10, 0, 1],
		]);
	} finally {
		target.dispose();
	}
});

test("拖动起点在按下前失效，不发送多余的抬起事件", async () => {
	const { target, start, events, hit } = windowTarget();
	try {
		await start();
		hit.mockReturnValueOnce(true).mockReturnValue(false);
		await expect(target.execute(drag)).rejects.toThrow("目标已变化");
		expect(events).toEqual([[1, 10, 10]]);
	} finally {
		target.dispose();
	}
});

test("立刻交还控制后，旧文本输入不再继续，新的拖动不会被旧动作释放", async () => {
	const { target, start, events } = windowTarget();
	try {
		await start();
		const text = { op: "text", text: "12345678901234旧输入" };
		const typing = target.execute(text);
		target.stop();
		await start();
		const dragging = target.execute(drag);
		target.stop();
		await start();
		const next = target.execute({ ...drag, x: 40 });
		const results = await Promise.allSettled([typing, dragging, next]);
		expect(results.map((r) => r.status)).toEqual(["rejected", "rejected", "fulfilled"]);
		expect(events.filter(([op]) => op === 6)).toEqual([[6, 0, 0, 0, 0, "12345678901234"]]);
		expect(events.filter(([op]) => op === 3)).toEqual([
			[3, 10, 10, 0, 1],
			[3, 80, 10, 0, 1],
		]);
	} finally {
		target.dispose();
	}
});

test("接管前的取帧结果不能覆盖恢复后的观察或暂停新任务", async () => {
	const { target, start, capture, pause, frame } = windowTarget();
	try {
		await start();
		let finish!: (value: typeof frame) => void;
		capture.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		const old = target.observe();
		target.stop();
		await start();
		finish({ ...frame, bounds: [20, 20, 100, 100] });
		await expect(old).rejects.toBeInstanceOf(FrameUnavailable);
		expect(pause).not.toHaveBeenCalled();
		await expect(target.execute({ op: "click", x: 10, y: 10 })).resolves.toBeUndefined();
	} finally {
		target.dispose();
	}
});

describe.each(["移动", "隐藏", "枚举失败同时隐藏"])("截图过程中%s窗口", (change) => {
	test.each(["当前观察", "旧观察", "仅共享"])("只暂停当前执行器：%s", async (mode) => {
		const { target, capture, pause, frame, visible } = windowTarget();
		capture.mockRestore();
		if (change === "枚举失败同时隐藏") sources.mockRejectedValueOnce(new Error("枚举失败"));
		else sources.mockResolvedValueOnce([]);
		try {
			target.arm(pause);
			const pending = mode === "仅共享" ? target.capture() : target.observe();
			if (mode === "旧观察") {
				target.stop();
				target.arm(pause);
			}
			// 原生窗口在异步枚举期间变化，截图后应重新读取边界。
			if (change === "移动") frame.bounds[0] = 20;
			else visible.mockReturnValue(false);
			await expect(pending).rejects.toBeInstanceOf(FrameUnavailable);
			expect(pause).toHaveBeenCalledTimes(mode === "当前观察" ? 1 : 0);
			if (mode === "当前观察")
				expect(pause).toHaveBeenCalledWith(expect.stringContaining(change === "移动" ? "位置或尺寸" : "恢复窗口"));
		} finally {
			target.dispose();
		}
	});
});

test("窗口仍可见时保留真实的采集错误，不提示恢复窗口", async () => {
	const { target, start, capture, pause } = windowTarget();
	capture.mockRestore();
	sources.mockRejectedValueOnce(new Error("枚举失败"));
	try {
		await expect(start()).rejects.toThrow("枚举失败");
		expect(pause).not.toHaveBeenCalled();
	} finally {
		target.dispose();
	}
});

test("定时观察丢失所选窗口立即停用旧帧，交还后重新检查可见性，不能改用同名窗口", async () => {
	const { target, start, events, capture, pause, visible } = windowTarget();
	const thumbnail = {
		isEmpty: () => false,
		getSize: () => ({ width: 100, height: 100 }),
		toJPEG: vi.fn(() => Buffer.from("abc")),
	};
	const source = { id: "window:1:0", name: "测试窗口", thumbnail };
	try {
		const old = await start();
		capture.mockRestore();
		sources.mockReset().mockResolvedValue([{ ...source, id: "window:2:0" }]);
		await expect(target.observe()).rejects.toBeInstanceOf(FrameUnavailable);
		expect(sources).toHaveBeenCalledOnce();
		expect(pause).toHaveBeenCalledWith(expect.stringContaining("恢复窗口"));
		expect(thumbnail.toJPEG).not.toHaveBeenCalled();
		await expect(target.execute({ op: "press", key: "Enter" }, old)).rejects.toThrow("暂停");
		visible.mockReturnValue(false);
		await expect(start()).rejects.toBeInstanceOf(FrameUnavailable);
		expect(pause).toHaveBeenCalledTimes(2);
		expect(events).toEqual([]);
		visible.mockReturnValue(true);
		sources.mockResolvedValueOnce([{ ...source, thumbnail: { isEmpty: () => true } }]).mockResolvedValueOnce([source]);
		const current = await start();
		const text = { op: "text", text: "继续" };
		await target.execute(text, current);
		expect(thumbnail.toJPEG).toHaveBeenCalledOnce();
		expect(events.filter(([op]) => op === 6)).toEqual([[6, 0, 0, 0, 0, "继续"]]);
	} finally {
		sources.mockReset();
		target.dispose();
	}
});

test("分段输入中显式接管立即中止，交还后不重放旧指令", async () => {
	const { target, start, events, pause, takeOver } = windowTarget();
	try {
		await start();
		const text = { op: "text", text: "12345678901234已接管" };
		const typing = target.execute(text);
		takeOver();
		await expect(typing).rejects.toThrow();
		expect(pause).toHaveBeenCalledOnce();
		await start();
		const next = { op: "text", text: "新指令" };
		await target.execute(next);
		expect(events.filter(([op]) => op === 6).map((e) => e.at(-1))).toEqual(["12345678901234", "新指令"]);
	} finally {
		target.dispose();
	}
});

test("不启用物理键鼠监听，普通输入和滚动不撤销本次控制", async () => {
	const { target, start, pause, watch } = windowTarget();
	try {
		await start();
		watch.mockReturnValue(42);
		const typing = { op: "text", text: "123456789012345" };
		await target.execute(typing);
		const scrolling = { op: "scroll", dy: -20 };
		await target.execute(scrolling);
		expect(watch).not.toHaveBeenCalled();
		expect(pause).not.toHaveBeenCalled();
	} finally {
		target.dispose();
	}
});

test.each(["screen:1:0", "window:1:0"])("%s 定时采集了新的焦点，仍根据决策帧拦截旧输入和回车", async (source) => {
	const { target, start, keyboardTarget, events, pause } = windowTarget(source);
	try {
		for (const action of [
			{ op: "text", text: "草稿" },
			{ op: "press", key: "Enter" },
		]) {
			// 两个原生对象即使给出去重用的同一提示，也必须核对实际控件身份。
			keyboardTarget.mockReturnValue({ id: "相同提示" });
			const decision = await start();
			keyboardTarget.mockReturnValue({ id: "相同提示" });
			await target.observe();
			await expect(target.execute(action, decision)).rejects.toMatchObject({ inputNotSent: true });
		}
		expect(events).toEqual([]);
		expect(pause).toHaveBeenCalledTimes(2);
		expect(pause).toHaveBeenCalledWith(expect.stringContaining("输入焦点"));
	} finally {
		target.dispose();
	}
});

test("焦点未知或在截图期间变化时允许鼠标定位，不能用新焦点补全旧指令", async () => {
	const { target, start, keyboardTarget, events, pause } = windowTarget();
	try {
		for (const before of [null, "旧输入框"]) {
			keyboardTarget.mockReturnValueOnce(before).mockReturnValue("新输入框");
			const decision = await start();
			await target.execute({ op: "click", x: 10, y: 10 }, decision);
			await target.observe();
			await expect(target.execute({ op: "press", key: "Enter" }, decision)).rejects.toThrow("输入焦点");
		}
		expect(events.map(([op]) => op)).toEqual([1, 2, 3, 1, 2, 3]);
		expect(pause).toHaveBeenCalledTimes(2);
	} finally {
		target.dispose();
	}
});

test.each(["screen:1:0", "window:1:0"])("%s 同一控件在截图前或截图后越界，移回后不能使用旧决策", async (source) => {
	const { target, start, focus, events, frame, pause } = windowTarget(source);
	// 单窗原生检查按窗口 ID 核对焦点，其他窗口即使有同名控件也返回 null。
	const single = source.startsWith("window:");
	const outside = single ? null : ([100, 0, 80, 80] as typeof frame.bounds);
	try {
		for (const before of [true, false]) {
			if (!before) focus.mockReturnValueOnce(frame.bounds);
			focus.mockReturnValueOnce(outside);
			const decision = await start();
			expect(focus).toHaveBeenCalledWith(single ? 1 : 0);
			await target.execute({ op: "click", x: 10, y: 10 }, decision);
			await target.observe();
			const text = { op: "text", text: "旧指令" };
			await expect(target.execute(text, decision)).rejects.toMatchObject({ inputNotSent: true });
		}
		expect(events.map(([op]) => op)).toEqual([1, 2, 3, 1, 2, 3]);
		expect(pause).toHaveBeenCalledTimes(2);
	} finally {
		target.dispose();
	}
});

test.each(["screen:1:0", "window:1:0"])("%s 分段输入中焦点改变，保留已发段且不向新位置续写", async (source) => {
	const { target, start, events, keyboardTarget, pause } = windowTarget(source);
	try {
		const decision = await start();
		const text = { op: "text", text: "12345678901234第二段" };
		const typing = target.execute(text, decision);
		keyboardTarget.mockReturnValue("另一个控件");
		await target.observe();
		await expect(typing).rejects.toThrow("输入焦点");
		expect(events).toEqual([
			[6, 0, 0, 0, 0, "12345678901234"],
			[7, 0, 0, 0, 0, "12345678901234"],
		]);
		expect(pause).toHaveBeenCalledOnce();
	} finally {
		target.dispose();
	}
});

test("组合键的焦点中途失效，立即释放已按下的修饰键，未发送的回车也不发抬键", async () => {
	const { target, start, events, keyboardTarget, pause } = windowTarget();
	try {
		const decision = await start();
		keyboardTarget.mockReturnValueOnce("编辑框").mockReturnValue(null);
		const chord = { op: "hotkey", keys: ["Shift", "Enter"] };
		await expect(target.execute(chord, decision)).rejects.toMatchObject({ inputNotSent: true });
		expect(events).toEqual([
			[6, 56, 1 << 17],
			[7, 56, 0],
		]);
		expect(pause).toHaveBeenCalledOnce();
	} finally {
		target.dispose();
	}
});

test("单窗按实际按键字段检查系统快捷键，多余的字段不改变限制范围", async () => {
	const { target, start, events } = windowTarget();
	try {
		const decision = await start();
		const press = { op: "press", key: "Meta", keys: ["Shift"] };
		const hotkey = { op: "hotkey", keys: ["control", "v"], key: "Shift" };
		for (const action of [press, hotkey]) await expect(target.execute(action, decision)).rejects.toThrow("系统快捷键");
		expect(events).toEqual([]);
	} finally {
		target.dispose();
	}
});

test("整屏允许已核实的浮动焦点，焦点未知或跨屏时停止按键并给出原因", async () => {
	const focus = vi.fn<() => [number, number, number, number] | null>(() => [10, 10, 65, 18]);
	const input = vi.fn(() => true);
	const post = Object.assign(input, { bounds: focus, windowExists: () => true, keyboardTarget: () => "浮窗" });
	const display = new MacScreen("screen:1:0", "1", "主屏", post);
	const pause = vi.fn(() => display.stop());
	vi.spyOn(display, "capture").mockResolvedValue({
		width: 100,
		height: 100,
		data: "YWJj",
		time: 1,
		x: 1,
		y: 1,
		bounds: [0, 0, 100, 100],
	});
	const key = { op: "text", text: "杭州" };
	try {
		display.arm(pause);
		await display.observe();
		await display.execute(key);
		expect(input).toHaveBeenCalledWith(6, 0, 0, 0, 0, "杭州");
		for (const bad of [null, [91, 0, 30, 18] as [number, number, number, number]]) {
			display.arm(pause);
			await display.observe();
			focus.mockReturnValueOnce(bad);
			input.mockClear();
			await expect(display.execute(key)).rejects.toThrow("输入焦点");
			expect(pause).toHaveBeenCalledWith(expect.stringContaining("焦点"));
			expect(input).not.toHaveBeenCalledWith(6, 0, 0, 0, 0, "杭州");
		}
	} finally {
		display.dispose();
	}
});
