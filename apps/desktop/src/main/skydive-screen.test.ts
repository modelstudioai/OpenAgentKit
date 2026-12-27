import { expect, test, vi } from "vitest";
import { FrameUnavailable, MacScreen } from "./skydive-screen.ts";

vi.mock("electron", () => ({
	screen: { getCursorScreenPoint: () => ({ x: 10, y: 10 }) },
	systemPreferences: { isTrustedAccessibilityClient: () => true },
}));

function windowTarget() {
	const bounds: [number, number, number, number] = [0, 0, 100, 100];
	const frame = { width: 100, height: 100, data: "QUJD", time: 1, x: 10, y: 10, bounds };
	const events: (string | number)[][] = [];
	const hit = vi.fn((x: number) => x < 100);
	let generation = 1;
	const post = Object.assign(
		(op: number, ...args: (string | number)[]) => {
			if (op > 0) events.push([op, ...args]);
			return true;
		},
		{
			bounds: (_id: number, ...point: number[]) => (point.length === 2 && !hit(point[0]!) ? null : bounds),
			windowExists: () => true,
			// 无物理输入时，停止并重新监听可能得到相同的计数。
			watch: () => generation,
		},
	);
	const target = new MacScreen("window:1:0", "", "测试窗口", post);
	const capture = vi.spyOn(target, "capture").mockResolvedValue(frame);
	const pause = vi.fn(() => target.stop());
	async function start() {
		target.arm(pause);
		await target.observe();
	}
	const takeOver = () => {
		generation++;
	};
	return { target, start, events, hit, pause, capture, frame, takeOver };
}

const drag = { op: "drag", x: 10, y: 10, to_x: 80, to_y: 10 };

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

test("立刻恢复监听后，旧文本输入不再继续，新的拖动不会被旧动作释放", async () => {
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

test("分段输入比监听定时器更早发现接管时也通知暂停，允许继续", async () => {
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
