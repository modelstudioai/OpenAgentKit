import { createRequest } from "@openagentkit/sdk/request";
import { createLocalToolsController } from "@openagentkit/sdk/sessions";
import i18n from "i18next";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import en from "../i18n/locales/en/chat.ts";
import enCommon from "../i18n/locales/en/common.ts";
import zh from "../i18n/locales/zh-CN/chat.ts";
import zhCommon from "../i18n/locales/zh-CN/common.ts";
import { createExampleClient } from "./backend.ts";
import {
	createLocalToolsHost,
	createLocalWorkspace,
	LocalToolsSendError,
	localCallLabel,
	localCommand,
	localDiagnostics,
	localToolError,
	localToolInfo,
	localToolStatus,
	onAutomaticReset,
	selectionAfterConnect,
	suggestedTools,
} from "./local-tools.ts";

function browser(kitDesktop?: unknown) {
	const target = Object.assign(new EventTarget(), { location: new URL("https://web.example.test/chat"), kitDesktop });
	vi.stubGlobal("window", target);
	return target;
}

describe("本地工具连接与会话交接", () => {
	beforeAll(async () => {
		await i18n.init({
			lng: "en",
			defaultNS: "common",
			resources: { en: { chat: en, common: enCommon }, "zh-CN": { chat: zh, common: zhCommon } },
			interpolation: { escapeValue: false },
		});
	});
	afterEach(() => vi.unstubAllGlobals());

	it("切换语言只更新标签与诊断，保留扩展原文、工具身份和授权", async () => {
		await i18n.changeLanguage("en");
		const controller = createLocalToolsController(
			createExampleClient(createRequest({ baseUrl: "https://api.example.test" })),
			{
				request: async () => ({
					workspace: "demo",
					tools: [
						{
							id: "skill:手动:notes",
							kind: "skill",
							label: "notes（手动）",
							title: "notes",
							source: "manual",
							description: "说明",
							summary: "原作者的描述",
							functionNames: ["kit_local_skill_run_notes"],
							confirmation: true,
						},
						{
							id: "mcp:x:search",
							kind: "mcp",
							label: "x / search",
							description: "调用本机 MCP 工具",
							summary: "",
							confirmation: true,
						},
					],
					diagnostics: ["本机诊断"],
					issues: [{ code: "mcpUnavailable", name: "demo-server" }],
				}),
			},
		);
		await controller.connect();
		await controller.enable(["skill:手动:notes"], false);
		const state = controller.getSnapshot();
		expect(localCallLabel(state, "kit_local_skill_run_notes")).toBe("notes (Added manually)");
		expect(localToolInfo(state.tools[0]!).description).toBe("原作者的描述");
		expect(localToolInfo(state.tools[1]!).description).toBe("Call this local MCP tool.");
		expect(localDiagnostics(state)).toContain("MCP server demo-server is unavailable");
		expect(localToolError({ ...state, errorCode: "receipt" })).toContain("Delivery is unconfirmed");
		await i18n.changeLanguage("zh-CN");
		expect(localCallLabel(state, "kit_local_skill_run_notes")).toBe("notes（手动添加）");
		expect(localDiagnostics(state)).toContain("MCP 服务 demo-server 不可用");
		expect(controller.getSnapshot().ids).toEqual(["skill:手动:notes"]);
		controller.dispose();
	});

	it("启动指引区分 Web 与服务端来源，凭证不会通过命令或其他网络目标泄露", async () => {
		browser();
		const command = localCommand("https://api.example.test/prefix?api=private", "47330");
		expect(command.split("\n")).toEqual([
			"pnpm install --frozen-lockfile",
			"pnpm --filter @openagentkit/local-tools build",
			'node packages/local-tools/dist/bin.js start --origin "https://web.example.test" --server-origin "https://api.example.test" --workspace . --port 47330',
		]);
		const request = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(Response.json({ token: "ephemeral" }))
			.mockResolvedValueOnce(Response.json({ data: { workspace: "demo" } }))
			.mockResolvedValueOnce(Response.json({ data: null }));
		vi.stubGlobal("fetch", request);
		const host = createLocalToolsHost();
		await expect(host.prepare("47329@elsewhere.example", "00001234")).rejects.toThrow();
		expect(request).not.toHaveBeenCalled();
		await host.prepare("47330", "00001234");
		await expect(host.request({ op: "list" })).resolves.toEqual({ workspace: "demo" });
		host.disconnect();
		await expect(host.request({ op: "list" })).rejects.toThrow();
		expect(request.mock.calls).toHaveLength(3);
		const [connect, rpc, close] = request.mock.calls;
		expect(connect?.[0]).toBe("http://127.0.0.1:47330/connect");
		expect(connect?.[1]).toMatchObject({
			body: JSON.stringify({ code: "00001234" }),
			credentials: "omit",
			redirect: "error",
		});
		expect(new Headers(connect?.[1]?.headers).has("authorization")).toBe(false);
		expect(rpc?.[0]).toBe("http://127.0.0.1:47330/rpc");
		expect(new Headers(rpc?.[1]?.headers).get("authorization")).toBe("Bearer ephemeral");
		expect(close?.[1]).toMatchObject({ body: JSON.stringify({ op: "disconnect" }), keepalive: true });
	});

	it("切会话后迟到的连接立即释放，旧令牌不能绑定到新会话", async () => {
		browser();
		let finish!: (response: Response) => void;
		const wait = new Promise<Response>((resolve) => {
			finish = resolve;
		});
		const request = vi
			.fn<typeof fetch>()
			.mockReturnValueOnce(wait)
			.mockResolvedValueOnce(Response.json({ data: null }));
		vi.stubGlobal("fetch", request);
		const host = createLocalToolsHost();
		const preparing = host.prepare("47329", "01234567");
		host.disconnect();
		finish(Response.json({ token: "late" }));
		await expect(preparing).resolves.toBe(false);
		await expect(host.request({ op: "bind" })).rejects.toThrow();
		expect(request.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({ op: "disconnect" }));
	});

	it.each(["切换会话", "退出登录"])("%s 会撤销未返回的原生选择器，迟到的目录不能用于连接", async (action) => {
		let finish!: (result: boolean) => void;
		const picker = new Promise<boolean>((resolve) => {
			finish = resolve;
		});
		const localTools = vi.fn(async ({ op }: { op: string }) => (op === "configure" ? picker : null));
		browser({ role: "main", localTools });
		const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ data: { mode: "preset", pending: [] } }));
		const local = createLocalWorkspace(
			createExampleClient(createRequest({ baseUrl: "https://api.example.test", fetchImpl })),
		);
		const cleanup = local.listen();
		const preparing = local.connect("", "");
		if (action === "切换会话") local.controller.select("other");
		else cleanup();
		finish(true);
		await expect(preparing).resolves.toBe(false);
		expect(localTools.mock.calls).toEqual([[{ op: "configure" }], [{ op: "disconnect" }]]);
		expect(local.controller.getSnapshot().connected).toBe(false);
		if (action === "切换会话") cleanup();
	});

	it("取消原生扩展选择保留已绑定连接，不丢失在途请求", async () => {
		let finish!: (result: string) => void;
		const pending = new Promise<string>((resolve) => {
			finish = resolve;
		});
		const localTools = vi.fn(async ({ op }: { op: string }) => {
			if (op === "execute") return pending;
			return op === "configure";
		});
		browser({ role: "main", localTools });
		const host = createLocalToolsHost();
		await host.prepare("", "");
		const executing = host.request({ op: "execute" });
		await expect(host.prepare("", "", "mcpConfig")).resolves.toBe(false);
		finish("ok");
		await expect(executing).resolves.toBe("ok");
		host.disconnect();
	});

	it("刷新扩展目录保留有效手选项，已取消的只读工具、新扩展及替换来源中的同名工具均不自动勾选", async () => {
		const localTools = async ({ op }: { op: string }) => {
			if (op !== "list") return true;
			return {
				workspace: "demo",
				tools: [
					{ id: "read", kind: "file", confirmation: false },
					{ id: "write", kind: "file", confirmation: true },
					{ id: "saved", kind: "skill", source: "project" },
					{ id: "extra", kind: "skill", source: "manual" },
					{ id: "search", kind: "mcp" },
					{ id: "new", kind: "mcp" },
				].map((item) => ({ label: item.id, description: item.id, confirmation: true, ...item })),
			};
		};
		browser({ role: "main", localTools });
		const local = createLocalWorkspace(createExampleClient(createRequest({ baseUrl: "https://api.example.test" })));
		await local.connect("", "");
		const state = local.controller.getSnapshot();
		const selected = ["write", "saved", "extra", "search", "gone"];
		expect(selectionAfterConnect(state, undefined, [])).toEqual(["read"]);
		expect(selectionAfterConnect(state, "mcpConfig", selected)).toEqual(["write", "saved", "extra"]);
		expect(selectionAfterConnect(state, "skillsDir", selected)).toEqual(["write", "saved", "search"]);
		expect(selectionAfterConnect(state, "skillsDir", [])).toEqual([]);
		local.disconnect();
	});

	it.each([true, false])("核验失败撤回已开启或尚待确认的全自动，恢复后不自动开启（已生效 %s）", async (automatic) => {
		const definition = { type: "function", name: "kit_local_write", description: "write", parameters: {} };
		const localTools = async ({ op }: { op: string }) => {
			if (op === "list") {
				return {
					workspace: "demo",
					tools: [{ id: "write", label: "write", kind: "file", description: "write", confirmation: true }],
				};
			}
			if (op === "bind") return { tools: [definition], confirm: [definition.name] };
			return true;
		};
		browser({ role: "main", localTools });
		let failed = false;
		const fetchImpl = async () => {
			if (failed) throw new Error("offline");
			return Response.json({ data: { mode: "preset", pending: [] } });
		};
		const local = createLocalWorkspace(
			createExampleClient(createRequest({ baseUrl: "https://api.example.test", fetchImpl })),
		);
		const { controller } = local;
		const reset = vi.fn();
		const unsubscribe = onAutomaticReset(controller, reset);
		vi.useFakeTimers();
		try {
			await local.connect("", "");
			await controller.enable(["write"], automatic);
			await controller.beforeSend("session");
			await vi.advanceTimersByTimeAsync(0);
			expect(controller.getSnapshot()).toMatchObject({ automatic, enabled: true });
			expect(reset).not.toHaveBeenCalled();
			failed = true;
			await vi.advanceTimersToNextTimerAsync();
			expect(controller.getSnapshot().error).toBeTruthy();
			expect(reset).toHaveBeenCalledTimes(1);
			failed = false;
			await controller.retry();
			expect(controller.getSnapshot()).toMatchObject({ automatic: false, enabled: true, error: undefined });
			expect(reset).toHaveBeenCalledTimes(1);
		} finally {
			unsubscribe();
			local.disconnect();
			vi.useRealTimers();
		}
	});

	it("首发只读取会话能力，离线清空本机授权且不阻止普通消息", async () => {
		const definition = { type: "function", name: "kit_local_write", description: "replace a file", parameters: {} };
		const tools = [
			{ id: "read", label: "Read", kind: "file", description: "read a file", confirmation: false },
			{ id: "write", label: "Write", kind: "file", description: "replace a file", confirmation: true },
		];
		const localTools = vi.fn(async ({ op }: { op: string }) => {
			if (op === "configure") return true;
			if (op === "list") return { workspace: "demo", tools };
			if (op === "bind") return { tools: [definition], confirm: [definition.name] };
			return null;
		});
		const target = browser({ role: "main", localTools });
		const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ data: { mode: "preset", pending: [] } }));
		const local = createLocalWorkspace(
			createExampleClient(createRequest({ baseUrl: "https://api.example.test", fetchImpl })),
		);
		const cleanup = local.listen();
		try {
			await local.connect("", "");
			expect(suggestedTools(local.controller.getSnapshot())).toEqual(["read"]);
			await local.controller.enable(["write"], true);
			expect(fetchImpl).not.toHaveBeenCalled();
			local.prepareFirstSend("draft/id");
			local.controller.select("draft/id");
			await local.beforeSend("draft/id");
			expect(local.controller.getSnapshot()).toMatchObject({
				enabled: true,
				automatic: true,
				awaitingConnection: false,
			});
			expect(fetchImpl).toHaveBeenCalled();
			for (const [url, init] of fetchImpl.mock.calls) {
				expect(url).toBe("https://api.example.test/api/kit/sessions/draft%2Fid/local-tools");
				expect(init?.method ?? "GET").toBe("GET");
				expect(init?.body).toBeUndefined();
			}
			target.dispatchEvent(new Event("offline"));
			expect(local.controller.getSnapshot()).toMatchObject({ enabled: false, automatic: false, connected: false });
			await expect(local.beforeSend("draft/id")).resolves.toBeUndefined();
			expect(localToolStatus(local.controller.getSnapshot())).toBe("title");
			expect(localTools).toHaveBeenLastCalledWith({ op: "disconnect" });
		} finally {
			cleanup();
		}
	});

	it.each([
		["zh-CN", "消息未发送", "继续普通聊天"],
		["en", "Message not sent", "Continue chatting without them"],
	])("旧 Agent 首次授权失败明确提示，普通重发无需再连接（%s）", async (locale, sendHint, settingsHint) => {
		await i18n.changeLanguage(locale);
		const localTools = vi.fn(async ({ op }: { op: string }) =>
			op === "list"
				? {
						workspace: "demo",
						tools: [{ id: "read", kind: "file", label: "read", description: "read", confirmation: false }],
					}
				: true,
		);
		browser({ role: "main", localTools });
		const fetchImpl = async () => Response.json({ data: { mode: "unsupported", pending: [] } });
		const local = createLocalWorkspace(
			createExampleClient(createRequest({ baseUrl: "https://api.example.test", fetchImpl })),
		);
		await local.connect("", "");
		await local.controller.enable(["read"], false);
		local.prepareFirstSend("legacy");
		local.controller.select("legacy");
		const first = local.beforeSend("legacy");
		await expect(first).rejects.toBeInstanceOf(LocalToolsSendError);
		await expect(first).rejects.toThrow(sendHint);
		const state = local.controller.getSnapshot();
		expect(localToolStatus(state)).toBe("unsupported");
		expect(localToolError(state)).toContain(settingsHint);
		await expect(local.beforeSend("legacy")).resolves.toBeUndefined();
		expect(localTools.mock.calls.some(([input]) => input.op === "bind")).toBe(false);
		local.disconnect();
	});

	it("只有真正待本机处理的会话需要重连，停止后恢复普通聊天", async () => {
		browser();
		const call = { name: "kit_local_catalog", arguments: {}, call_id: "call-1", request_event_id: "event-1" };
		const fetchImpl = async () => Response.json({ data: { mode: "preset", pending: [call] } });
		const local = createLocalWorkspace(
			createExampleClient(createRequest({ baseUrl: "https://api.example.test", fetchImpl })),
		);
		local.controller.select("waiting");
		await vi.waitFor(() => expect(localToolStatus(local.controller.getSnapshot())).toBe("reconnect"));
		await local.controller.cancel(async () => {});
		expect(localToolStatus(local.controller.getSnapshot())).toBe("title");
		await expect(local.beforeSend("waiting")).resolves.toBeUndefined();
		local.disconnect();
	});
});
