import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";

test("核对来源时更换同源主框架或销毁窗口，旧请求均不能打开登录窗", async () => {
	const url = "https://kit.example.test/";
	const sender = Object.assign(new EventEmitter(), {
		mainFrame: { url },
		loadURL: async () => {},
		setWindowOpenHandler: vi.fn(),
	});
	const event = {
		sender,
		get senderFrame() {
			return sender.mainFrame;
		},
	};
	const handlers = new Map<string, (evt: typeof event, input: unknown) => Promise<unknown>>();
	const win = Object.assign(new EventEmitter(), {
		webContents: sender,
		show: vi.fn(),
		isDestroyed: vi.fn(() => false),
	});
	const create = vi.fn(() => win);
	vi.doMock("electron", () => ({
		app: { isPackaged: true, on: vi.fn(), whenReady: async () => {}, getPath: () => "/mock-user-data" },
		screen: { on: vi.fn() },
		powerMonitor: { on: vi.fn() },
		session: { fromPartition: () => ({ setPermissionRequestHandler: vi.fn() }) },
		BrowserWindow: create,
		ipcMain: { handle: handlers.set.bind(handlers), on: vi.fn() },
	}));
	vi.stubGlobal("__KIT_DESKTOP_SERVER_URL__", url);
	vi.stubGlobal("__KIT_COMPUTER_USE_RELEASE__", null);
	const config = { issuer: "https://id.example.test/realms/test", clientId: "desktop" };
	const read = vi.fn(async () => Response.json({ data: { auth: { mode: "oidc", oidc: config } } }));
	vi.stubGlobal("fetch", read);
	try {
		await import("./index.ts");
		handlers.get("kit:ready")!(event, 2);
		const login = () => handlers.get("kit:login")!(event, config);
		const first = login();
		sender.mainFrame = { url };
		await expect(first).rejects.toThrow("无效的桌面窗口");
		const next = login();
		win.isDestroyed.mockReturnValue(true);
		await expect(next).rejects.toThrow("无效的桌面窗口");
		expect(read).toHaveBeenCalledTimes(2);
		expect(create).toHaveBeenCalledTimes(1);
	} finally {
		vi.unstubAllGlobals();
		vi.doUnmock("electron");
	}
});
