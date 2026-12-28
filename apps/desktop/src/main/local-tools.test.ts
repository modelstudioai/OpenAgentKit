import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import { DesktopTools } from "./local-tools.ts";

const api = "https://kit.example.test/api/";

class Worker extends EventEmitter {
	pid = 1;
	stdout = null;
	stderr = null;
	postMessage = vi.fn();
	kill = vi.fn(() => true);
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { resolve, promise };
}

afterEach(() => {
	vi.useRealTimers();
});

test("宿主不猜测取消目标，只转交本代 Worker 核验的票据，断开时全量清理", async () => {
	const child = new Worker();
	const stop = vi.fn();
	const tools = new DesktopTools(
		api,
		() => child,
		async () => undefined,
		{
			workspace: () => "/work",
			run: vi.fn(),
			stop,
		},
	);
	await tools.request({ op: "skydive" });
	const cancel = tools.request({ op: "cancel" });
	child.emit("message", { id: 1, data: null });
	await cancel;
	expect(stop).not.toHaveBeenCalled();
	child.emit("message", { abort: 2 });
	await tools.request({ op: "disconnect" });
	child.emit("message", { abort: 3 });
	expect(stop.mock.calls).toEqual([[2], ["disconnect"]]);
	child.emit("exit");
});

test("只从原生选择器取路径，取消扩展选择保留绑定，取消执行的回执不会串给执行请求", async () => {
	const child = new Worker();
	const choose = vi
		.fn<() => Promise<string | undefined>>()
		.mockResolvedValueOnce("/workspace")
		.mockResolvedValue(undefined);
	const tools = new DesktopTools(api, () => child, choose);
	await expect(tools.request({ op: "mcpConfig" })).rejects.toThrow("请先选择工作区");
	await tools.request({ op: "configure", workspace: "/other", mcpConfig: "/other.json" });
	const bind = { op: "bind", sessionId: "s", ids: ["write"], automatic: false };
	const binding = tools.request(bind);
	const summary = {
		bindingId: "local-grant",
		inferredWriteProtection: true,
		tools: [{ type: "function", name: "kit_local_write", description: "write", parameters: {} }],
		confirm: ["kit_local_write"],
	};
	child.emit("message", { id: 1, data: summary });
	await expect(binding).resolves.toEqual(summary);
	const execute = {
		op: "execute",
		sessionId: "s",
		bindingId: summary.bindingId,
		turnEventId: "turn-1",
		writeTarget: { location: "local", path: "notes.md", source: "inferred" },
		call: {
			request_event_id: "e",
			call_id: "c",
			name: "kit_local_write",
			arguments: { path: "notes.md", content: "ok" },
		},
		approved: true,
	};
	const call = tools.request(execute);
	await expect(tools.request({ op: "mcpConfig" })).resolves.toBe(false);
	const cancel = tools.request({ op: "cancel" });
	expect(child.postMessage.mock.calls).toEqual([
		[{ settings: { workspace: "/workspace", serverOrigin: "https://kit.example.test" } }],
		[{ id: 1, input: bind }],
		[{ id: 2, input: execute }],
		[{ id: 3, input: { op: "cancel" } }],
	]);
	child.emit("message", { id: 3, data: null });
	child.emit("message", { id: 2, data: { is_error: true, output: "已取消" } });
	await expect(cancel).resolves.toBeNull();
	await expect(call).resolves.toMatchObject({ is_error: true });
	child.emit("exit", 0);
});

test("断连后返回的旧选择器不能覆盖重连工作区，旧子进程的消息和退出不会影响新请求", async () => {
	const old = new Worker();
	const current = new Worker();
	const picker = deferred<string>();
	const choose = vi.fn().mockResolvedValueOnce("/a").mockReturnValueOnce(picker.promise).mockResolvedValueOnce("/b");
	const tools = new DesktopTools(api, vi.fn().mockReturnValueOnce(old).mockReturnValueOnce(current), choose);
	await tools.request({ op: "configure" });
	const pending = tools.request({ op: "list" });
	const extension = tools.request({ op: "skillsDir" });
	await tools.request({ op: "disconnect" });
	await expect(pending).rejects.toThrow("连接已关闭");
	expect(old.postMessage).toHaveBeenLastCalledWith({ close: true });
	await tools.request({ op: "configure" });
	picker.resolve("/old-skills");
	await expect(extension).resolves.toBe(false);
	const next = tools.request({ op: "list" });
	expect(current.postMessage).toHaveBeenCalledWith({
		settings: { workspace: "/b", serverOrigin: "https://kit.example.test" },
	});
	old.emit("message", { id: 2, data: "stale" });
	old.emit("exit", 0);
	current.emit("message", { id: 2, data: "fresh" });
	await expect(next).resolves.toBe("fresh");
	current.emit("exit", 0);
});

test.each(["exit", "error"])("子进程 %s 时拒绝全部待办、清理计时器并撤销旧授权", async (event) => {
	vi.useFakeTimers();
	const child = new Worker();
	const tools = new DesktopTools(
		api,
		() => child,
		async () => "/workspace",
	);
	await tools.request({ op: "configure" });
	const execute = tools.request({ op: "execute" });
	const cancel = tools.request({ op: "cancel" });
	child.emit(event, event === "exit" ? 1 : "FatalError");
	await expect(execute).rejects.toThrow("连接已关闭");
	await expect(cancel).rejects.toThrow("连接已关闭");
	await expect(tools.request({ op: "list" })).rejects.toThrow("本机操作不可用");
	expect(vi.getTimerCount()).toBe(0);
});

test("向已断开的子进程发消息失败时立即撤销连接，不泄漏异常内容或残留超时任务", async () => {
	vi.useFakeTimers();
	const child = new Worker();
	const tools = new DesktopTools(
		api,
		() => child,
		async () => "/workspace",
	);
	await tools.request({ op: "configure" });
	child.postMessage
		.mockImplementationOnce(() => {})
		.mockImplementation(() => {
			throw new Error("closed /private/settings");
		});
	await expect(tools.request({ op: "list" })).rejects.toThrow("连接已关闭");
	await expect(tools.request({ op: "list" })).rejects.toThrow("本机操作不可用");
	expect(child.kill).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

test("主框架跳转时撤销未完成的原生选择，新页面不能沿用旧授权", async () => {
	const url = "https://kit.example.test/";
	const sender = Object.assign(new EventEmitter(), {
		mainFrame: { url },
		loadURL: async () => {},
		setWindowOpenHandler: vi.fn(),
	});
	const event = { sender, senderFrame: sender.mainFrame };
	const handlers = new Map<string, (evt: typeof event, input: unknown) => Promise<unknown>>();
	const win = Object.assign(new EventEmitter(), { webContents: sender, show: vi.fn(), isDestroyed: () => false });
	const picker = deferred<{ canceled: boolean; filePaths: string[] }>();
	const choose = vi.fn(() => picker.promise);
	const getLocale = vi.fn(() => "en-US");
	const fork = vi.fn();
	vi.doMock("electron", () => ({
		app: { isPackaged: true, on: vi.fn(), whenReady: async () => {}, getLocale },
		session: { fromPartition: () => ({ setPermissionRequestHandler: vi.fn() }) },
		globalShortcut: { register: vi.fn() },
		BrowserWindow: vi.fn(() => win),
		ipcMain: { handle: handlers.set.bind(handlers), on: vi.fn() },
		dialog: { showOpenDialog: choose },
		utilityProcess: { fork },
	}));
	vi.stubGlobal("__KIT_DESKTOP_SERVER_URL__", url);
	try {
		await import("./index.ts");
		const ready = handlers.get("kit:ready")!;
		const request = handlers.get("kit:local-tools")!;
		ready(event, 2);
		await expect(request({ sender, senderFrame: { url } }, { op: "configure" })).rejects.toThrow("无效的桌面窗口");
		expect(choose).not.toHaveBeenCalled();
		const selecting = request(event, { op: "configure" });
		expect(choose).toHaveBeenCalledWith(
			win,
			expect.objectContaining({ title: expect.stringMatching(/Choose a folder/) }),
		);
		sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false, url });
		sender.mainFrame = { url };
		const next = { sender, senderFrame: sender.mainFrame };
		ready(next, 2);
		picker.resolve({ canceled: false, filePaths: ["/workspace"] });
		await expect(selecting).rejects.toThrow("无效的桌面窗口");
		await expect(request(next, { op: "list" })).rejects.toThrow("本机操作不可用");
		expect(fork).not.toHaveBeenCalled();
		await request(next, { op: "configure" });
		await request(next, { op: "mcpConfig" });
		expect(choose).toHaveBeenLastCalledWith(
			win,
			expect.objectContaining({ message: expect.stringMatching(/trusted MCP.*starts.*local services/) }),
		);
		getLocale.mockReturnValue("zh-CN");
		await request(next, { op: "skillsDir" });
		expect(choose).toHaveBeenLastCalledWith(win, expect.objectContaining({ title: "选择本机 Skill 文件夹" }));
		getLocale.mockReturnValue("fr");
		await request(next, { op: "mcpConfig" });
		expect(choose).toHaveBeenLastCalledWith(win, expect.objectContaining({ message: expect.stringContaining("受信") }));
	} finally {
		vi.unstubAllGlobals();
		vi.doUnmock("electron");
	}
});
