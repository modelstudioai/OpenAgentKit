import type { BrowserWindow } from "electron";
import { expect, it, vi } from "vitest";
import { Skydive } from "./skydive.ts";

const register = vi.hoisted(() => vi.fn<(key: string, action: () => void) => boolean>());
const available = vi.hoisted(() => vi.fn(() => true));
vi.mock("electron", () => ({
	globalShortcut: { register },
	dialog: { showMessageBox: async () => ({ response: 1 }) },
}));
vi.mock("./skydive-controls.ts", () => ({
	SkyControls: class {
		show() {}
		close() {}
	},
}));
vi.mock("./skydive-screen.ts", () => ({
	supported: true,
	canRegisterTakeover: available,
	selectScreen: async () => ({
		name: "共享窗口",
		arm: vi.fn(),
		stop: vi.fn(),
		dispose: vi.fn(),
		exists: () => true,
		observe: async () => ({ data: "YWJj", width: 120, height: 100, time: Date.now(), x: 1, y: 1 }),
	}),
}));

it.each(["成功", "被占用", "异常", "系统独占"])("接管快捷键注册%s时如实报告，保留显式接管", async (result) => {
	available.mockReturnValue(result !== "系统独占");
	register.mockClear();
	let takeover: (() => void) | undefined;
	register.mockImplementation((key, action) => {
		if (key === "CommandOrControl+Shift+Space") {
			if (result === "成功") throw Error("唤起主窗不可用");
			return true;
		}
		if (key !== "CommandOrControl+Shift+Escape" || result === "被占用") return false;
		if (result === "异常") throw Error("无法注册接管键");
		takeover = action;
		return true;
	});
	const send = vi.fn();
	const sky = new Skydive(
		() => ({ isDestroyed: () => false, webContents: { send, isDestroyed: () => false } }) as unknown as BrowserWindow,
	);
	const enabled = result === "成功";
	try {
		sky.install();
		if (result === "系统独占") expect(register).toHaveBeenCalledTimes(1);
		await expect(sky.request("s", { op: "select" })).resolves.toMatchObject({ takeoverShortcut: enabled });
		await sky.request("s", { op: "task", text: "查看图表" });
		if (enabled) takeover!();
		else await sky.request("s", { op: "pause" });
		expect(send.mock.calls.findLast(([, e]) => e.kind === "state")?.[1].state).toMatchObject({
			phase: "paused",
			takeoverShortcut: enabled,
		});
	} finally {
		sky.close();
	}
});
