import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { desktopCapturer, Menu, screen, systemPreferences } from "electron";
import type { Action, DecisionFrame } from "../../vendor/skydive/src/index.d.mts";
import { createInput } from "../../vendor/skydive/src/input.mjs";

type Rect = [number, number, number, number];
type Native = {
	(op: number, ...args: (number | string)[]): unknown;
	bounds(id: number, ...args: number[]): Rect | null;
	keyboardTarget?(expected?: DecisionFrame["keyboardTarget"]): DecisionFrame["keyboardTarget"];
	canRegisterTakeover?(): boolean;
	identifyWindow?(id: number): object | null;
	windowExists(id: number, identity?: object): boolean;
};
export class FrameUnavailable extends Error {}
class FrameMoved extends FrameUnavailable {
	constructor() {
		super("共享画面的位置或尺寸已变化，请核对目标后再交给 Agent。");
	}
}
export const supported = process.platform === "darwin" && process.arch === "arm64";
function native(): Native {
	if (!supported) throw Error("仅支持 Apple Silicon Mac");
	return createRequire(import.meta.url)(join(import.meta.dirname, "../native/pixel-input.node"));
}

export function canRegisterTakeover() {
	return native().canRegisterTakeover?.() === true;
}

export async function selectScreen() {
	const sources = await desktopCapturer.getSources({
		types: ["window", "screen"],
		thumbnailSize: { width: 0, height: 0 },
	});
	const candidates = sources.filter((s) =>
		s.id.startsWith("screen:") ? !!s.display_id : !!s.name && !s.name.includes("OpenAgentKit"),
	);
	if (!candidates.length) throw Error("请先允许屏幕录制");
	const selection = await new Promise<Electron.DesktopCapturerSource | undefined>((resolve) => {
		const menu = Menu.buildFromTemplate([
			{ label: "所选画面将发送给模型服务", enabled: false },
			{ type: "separator" },
			...candidates.map((s) => ({
				label: (s.id.startsWith("screen:") ? "整屏 · " : "窗口 · ") + s.name.slice(0, 72),
				click: () => resolve(s),
			})),
		]);
		menu.popup({ callback: () => setImmediate(() => resolve(undefined)) });
	});
	if (selection)
		return new MacScreen(selection.id, selection.display_id, selection.name || `屏幕 ${selection.display_id}`);
}

function inside([left, top, width, height]: Rect, x: number, y: number) {
	return x >= left && x < left + width && y >= top && y < top + height;
}
function containsWindow(area: Rect, focus: Rect | null) {
	const [x, y, w, h] = area;
	return focus && focus[0] >= x && focus[1] >= y && focus[0] + focus[2] <= x + w && focus[1] + focus[3] <= y + h;
}
export class MacScreen {
	private readonly windowId: number;
	private windowIdentity?: object;
	private input?: ReturnType<typeof createInput>;
	private pause?: (reason: string) => void;
	private view?: DecisionFrame & { bounds: Rect; width: number; height: number; w: number; h: number };
	private executing?: DecisionFrame;
	constructor(
		private readonly source: string,
		private readonly display: string,
		readonly name: string,
		private readonly post: Native = native(),
	) {
		this.windowId = source.startsWith("window:") ? Number(source.split(":")[1]) : 0;
		if (source.startsWith("window:") && !this.windowId) throw Error("无法识别共享窗口");
	}
	exists() {
		return this.windowId
			? this.post.windowExists(this.windowId, this.windowIdentity)
			: screen.getAllDisplays().some((d) => String(d.id) === this.display);
	}
	private rect(): Rect {
		if (this.windowId) {
			const b = this.post.bounds(this.windowId);
			if (b && b[2] > 0 && b[3] > 0) return b;
		} else {
			const d = screen.getAllDisplays().find((d) => String(d.id) === this.display);
			if (d) return [d.bounds.x, d.bounds.y, d.bounds.width, d.bounds.height];
		}
		throw new FrameUnavailable("共享目标已变化");
	}
	private epoch = 0;

	// 首次枚举窗口时 Electron 可能给出空缩略图。只重新读取同一目标，不重试键鼠动作。
	private async thumbnail(bounds: Rect, observer?: ReturnType<typeof createInput>) {
		const epoch = this.epoch;
		const checkBounds = () => {
			if (epoch !== this.epoch || (observer && observer !== this.input)) throw new FrameUnavailable("观察已过期");
			if (this.rect().join() !== bounds.join()) throw new FrameMoved();
		};
		for (let n = 0; n < 3; n++) {
			if (n) await wait(80);
			checkBounds();
			let frames: Electron.DesktopCapturerSource[];
			try {
				frames = await desktopCapturer.getSources({
					types: [this.windowId ? "window" : "screen"],
					thumbnailSize: { width: 1152, height: 864 },
				});
			} finally {
				// 枚举失败时也要判断窗口是否已隐藏；仍可见才保留原始采集错误。
				checkBounds();
			}
			const image = frames.find(
				(s) => s.id === this.source && (this.windowId || s.display_id === this.display),
			)?.thumbnail;
			if (image && !image.isEmpty()) return image;
			// 定时观察发现窗口画面丢失时立即停用旧帧，避免等待重试期间仍按旧决策输入。
			if (this.windowId && observer && this.view) break;
		}
		throw new FrameUnavailable("共享目标不可见");
	}

	async capture(mode: "share" | "observe" = "share") {
		const b = this.rect();
		const image = await this.thumbnail(b, mode === "observe" ? this.input : undefined);
		const { width, height } = image.getSize();
		const [x, y, w, h] = b;
		const cursor = screen.getCursorScreenPoint();
		if (!w || !h || Math.abs(width / height / (w / h) - 1) > 0.05) throw Error("画面比例不匹配");
		const data = image.toJPEG(64).toString("base64");
		if (data.length > 450000) throw Error("当前画面过大");
		return {
			width,
			height,
			data,
			time: Date.now(),
			x: Math.round(((cursor.x - x) * width) / w),
			y: Math.round(((cursor.y - y) * height) / h),
			bounds: b,
		};
	}
	private focusInScope(bounds: Rect, focus: Rect | null) {
		return this.windowId ? focus?.join() === bounds.join() : containsWindow(bounds, focus);
	}
	private pauseForTargetChange(error: unknown) {
		if (error instanceof FrameMoved) this.pause?.(error.message);
		else if (this.windowId && error instanceof FrameUnavailable) {
			this.pause?.("共享窗口暂时不可见，请恢复窗口并核对画面后再交给 Agent。");
		}
	}
	async observe() {
		const input = this.input;
		if (!input) throw new FrameUnavailable("操作已暂停");
		const before = this.post.keyboardTarget?.();
		const focus = before ? this.post.bounds(this.windowId, 0) : null;
		let frame: Awaited<ReturnType<MacScreen["capture"]>>;
		try {
			frame = await this.capture("observe");
			if (input !== this.input) throw new FrameUnavailable("观察已过期");
			if (this.view && this.view.bounds.join() !== frame.bounds.join()) throw new FrameMoved();
		} catch (error) {
			// 只有当前执行器的观察可以暂停任务。仅共享取帧与接管前的旧请求不影响新任务。
			if (input === this.input) this.pauseForTargetChange(error);
			throw error;
		}
		const { width, height, bounds } = frame;
		// 系统焦点可能来自其他窗口或屏幕。采集前后均在共享范围内才允许按键，仍可用鼠标定位。
		const keyboardTarget =
			before &&
			this.focusInScope(bounds, focus) &&
			this.focusInScope(bounds, this.post.bounds(this.windowId, 0)) &&
			this.post.keyboardTarget?.(before) === before
				? before
				: null;
		this.view = { width, height, bounds, w: bounds[2], h: bounds[3], keyboardTarget };
		return { ...frame, keyboardTarget };
	}
	arm(pause: (reason: string) => void) {
		if (this.input) this.stop();
		if (!systemPreferences.isTrustedAccessibilityClient(true) || !this.post(-1)) throw Error("请启用辅助功能");
		if (this.windowId) {
			this.post.bounds(this.windowId, 1);
			// 只在已获辅助功能权限时关联原窗口。接管时保留，关闭或换目标后丢弃。
			this.windowIdentity ??= this.post.identifyWindow?.(this.windowId) ?? undefined;
		}
		this.view = undefined;
		// 每次接管都销毁当前输入实例，旧任务不能借用之后恢复的权限。
		this.input = createInput((op, ...args) => this.send(op, args));
		this.pause = pause;
	}
	private checkFocus(bounds: Rect) {
		if (!this.windowId && !containsWindow(bounds, this.post.bounds(0, 0))) {
			this.pause?.("无法确认键盘焦点在共享屏幕内，请将目标窗口置于前台再交给 Agent。");
			throw Error("输入焦点超出共享范围");
		}
		// 定时采集会刷新 view。每次按下及每段文字都与决策所用的帧核对。
		const expected = this.executing?.keyboardTarget;
		if (!expected || this.post.keyboardTarget?.(expected) !== expected) {
			this.pause?.("输入焦点已变化或无法核实，请核对输入位置和已输入的内容后再交给 Agent。");
			throw Error("输入焦点已变化或无法核实");
		}
	}
	private send(op: number, args: (number | string)[]) {
		const view = this.view;
		if (!view) throw Error("尚未观察桌面");
		const [ox, oy] = view.bounds;
		const pointer = op >= 1 && op <= 4;
		if (pointer) {
			args[0] = Number(args[0]) + ox;
			args[1] = Number(args[1]) + oy;
		}
		// 接管时仍需释放已按下的按键和鼠标，禁止继续移动、点击或输入。
		if (op === 3 || op === 7) return this.post(op, ...args);
		const { x, y } = pointer ? { x: Number(args[0]), y: Number(args[1]) } : screen.getCursorScreenPoint();
		const mouse = pointer || op === 5;
		const rect = this.windowId ? this.post.bounds(this.windowId, ...(mouse ? [x, y] : [0])) : this.rect();
		if (!this.input) throw Error("操作已暂停");
		if (!rect || rect.join() !== view.bounds.join() || (mouse && !inside(view.bounds, x, y))) {
			this.pause?.("目标被遮挡、失去焦点或超出共享范围，请核对后再交给 Agent。");
			throw Error("目标已变化");
		}
		if (op === 6) this.checkFocus(view.bounds);
		return this.post(op, ...args);
	}
	async execute(action: Action, frame: DecisionFrame | undefined = this.view) {
		const input = this.input;
		if (!input || !this.view) throw Error("操作已暂停");
		if (this.executing) throw Error("上一个桌面动作尚未结束");
		if (
			this.windowId &&
			(action.op === "hotkey" || action.op === "press") &&
			String(action.op === "press" ? action.key : action.keys).match(/cmd|meta|command|ctrl|control|⌘/i)
		)
			throw Error("窗口共享不允许系统快捷键");
		this.executing = { keyboardTarget: frame?.keyboardTarget ?? null };
		try {
			return await input.execute(action, this.view, () => this.input === input);
		} finally {
			if (this.input === input) this.executing = undefined;
		}
	}
	dispose() {
		this.epoch++;
		this.windowIdentity = undefined;
		this.stop();
	}
	stop() {
		const input = this.input;
		if (!input) return;
		this.input = undefined;
		this.executing = undefined;
		this.pause = undefined;
		try {
			input.release();
		} finally {
			this.view = undefined;
		}
	}
}
