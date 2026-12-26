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
	checkWriteTarget,
	createLocalToolsHost,
	createLocalWorkspace,
	draftWriteTarget,
	LocalToolsSendError,
	localCallLabel,
	localCommand,
	localDiagnostics,
	localExtensionGroups,
	localSelectionSummary,
	localToolError,
	localToolInfo,
	localToolStatus,
	localToolWaiting,
	localWorkspaceName,
	permissionMode,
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

	it("仅启用本机工具后才推断目标，手选优先，自动推断不能绕过缺失授权或歧义", () => {
		browser();
		const local = createLocalWorkspace(createExampleClient(createRequest({ baseUrl: "https://api.example.test" })));
		const text = "把本机项目 src 下面的 TODO 按文件归类，保存到这里的 TODO.md。";
		const target = draftWriteTarget(text, true);
		expect(target).toEqual({ location: "local", path: "TODO.md", source: "inferred" });
		expect(draftWriteTarget(text, false)).toBeUndefined();
		expect(draftWriteTarget(text, false, undefined, true)).toEqual(target);
		expect(draftWriteTarget("你好", false, undefined, true)).toBeUndefined();
		expect(draftWriteTarget("你好，讲个故事。", true)).toBeUndefined();
		expect(draftWriteTarget(text, true, { location: "cloud" })).toEqual({ location: "cloud" });
		const state = {
			...local.controller.getSnapshot(),
			enabled: true,
			connected: true,
			automatic: true,
			ids: ["read"],
			tools: [{ id: "write", label: "Write", kind: "file" as const, description: "write", confirmation: true }],
		};
		expect(() => checkWriteTarget(target, state)).toThrow(en.writeTarget.enableWrite);
		state.ids.push("write");
		expect(() => checkWriteTarget(target, state)).not.toThrow();
		expect(() => checkWriteTarget(target, { ...state, connected: false })).toThrow(en.writeTarget.enableWrite);
		const ambiguous = draftWriteTarget("请把报告保存到本机或云端的 report.md。", true);
		expect(() => checkWriteTarget(ambiguous, state)).toThrow(en.writeTarget.choose);
		expect(() => checkWriteTarget({ location: "confirm" }, state)).not.toThrow();
		local.disconnect();
	});

	it.each([
		["把本机项目中的待办保存到这里的 TODO.md。", "local", "TODO.md"],
		["读取本机 notes.md，导出到云端 /mnt/session/outputs/report.md。", "cloud", "/mnt/session/outputs/report.md"],
		["读取本机 notes.md，不要修改。", "none", undefined],
		["把 notes.md 改成今天的日期。", "confirm", undefined],
	] as const)("断开后按当前草稿保留 %s 的写入限制", (text, location, path) => {
		const retained = draftWriteTarget(text, false, undefined, true);
		expect(retained).toEqual({ location, ...(path && { path }), source: "inferred" });
		expect(retained).toEqual(draftWriteTarget(text, true));
		expect(draftWriteTarget(text, false)).toBeUndefined();
		expect(draftWriteTarget(text, false, { location: "none" }, true)).toEqual({ location: "none" });
		if (location === "confirm") {
			browser();
			const local = createLocalWorkspace(createExampleClient(createRequest({ baseUrl: "https://api.example.test" })));
			expect(() => checkWriteTarget(retained, local.controller.getSnapshot())).toThrow(en.writeTarget.choose);
			local.disconnect();
		}
	});

	it("草稿首发和后续轮分别绑定本轮写入限制，交接时改变保护则不能提交", async () => {
		browser();
		const fetchImpl = vi.fn(async () => Response.json({ data: { mode: "preset", pending: [] } }));
		const local = createLocalWorkspace(
			createExampleClient(createRequest({ baseUrl: "https://api.example.test", fetchImpl })),
		);
		const before = vi.spyOn(local.controller, "beforeSend");
		const target = { location: "local", path: "docs/TODO.md" } as const;
		const send = vi.fn(async (ack: (ids: readonly string[]) => void) => ack(["event-1"]));
		try {
			local.prepareFirstSend("draft", target);
			local.controller.select("draft");
			await local.send("draft", send, target);
			expect(before).toHaveBeenCalledExactlyOnceWith("draft", target);
			await local.send("draft", async (ack) => ack(["event-2"]), { location: "none" });
			expect(before).toHaveBeenLastCalledWith("draft", { location: "none" });
			await local.send("draft", async (ack) => ack(["event-3"]));
			expect(before).toHaveBeenLastCalledWith("draft", undefined);
			local.prepareFirstSend("draft", target);
			await expect(local.send("draft", send, { location: "cloud" })).rejects.toBeInstanceOf(LocalToolsSendError);
			local.prepareFirstSend("draft", { location: "none", source: "inferred" });
			await expect(local.send("draft", send, { location: "none" })).rejects.toThrow(en.writeTarget.changed);
			expect(send).toHaveBeenCalledOnce();
		} finally {
			local.disconnect();
		}
	});

	it("扩展搜索支持旧宿主描述、服务名和来源，不改变原清单", () => {
		const tools = [
			{
				id: "mcp:store:stock",
				label: "Store / stock",
				kind: "mcp" as const,
				description: "库存查询",
				confirmation: true,
			},
			{
				id: "skill:release",
				label: "Release",
				kind: "skill" as const,
				description: "发布检查",
				source: "project" as const,
				directory: ".agents" as const,
				confirmation: false,
			},
		];
		const counts = (mcp: string, skill: string) =>
			localExtensionGroups(tools, { mcp, skill }).map((group) => group.tools.length);
		expect(counts("sToRe", " .AGENTS ")).toEqual([1, 1]);
		expect(counts("库存", "Project")).toEqual([1, 1]);
		expect(counts("发布", "RELEASE")).toEqual([0, 1]);
		expect(counts("   ", "")).toEqual([1, 1]);
	});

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
		expect(localToolError({ ...state, errorCode: "targetChanged" })).toContain("stop this turn");
		await i18n.changeLanguage("zh-CN");
		expect(localToolError({ ...state, errorCode: "targetChanged" })).toContain("旧请求已暂停");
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

	it("文件和终端整体授权，换源只重置对应扩展，不增加旧会话授权", async () => {
		await i18n.changeLanguage("en");
		const builtins = ["read", "list", "glob", "grep", "write", "edit", "shell"];
		const localTools = async ({ op }: { op: string }) => {
			if (op !== "list") return true;
			return {
				workspace: "demo",
				tools: [
					...builtins.map((id) => ({
						id,
						kind: id === "shell" ? "shell" : "file",
						confirmation: ["write", "edit", "shell"].includes(id),
					})),
					{ id: "future", kind: "file" },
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
		const selected = [...builtins, "saved", "extra", "search", "gone"];
		expect(selectionAfterConnect(state, undefined, [])).toEqual(builtins);
		expect(selectionAfterConnect(state, "configure", selected)).toEqual(builtins);
		expect(selectionAfterConnect(state, "mcpConfig", selected)).toEqual([...builtins, "saved", "extra"]);
		expect(selectionAfterConnect(state, "skillsDir", selected)).toEqual([...builtins, "saved", "search"]);
		expect(selectionAfterConnect(state, "skillsDir", [])).toEqual(builtins);
		const previous = { ...state, enabled: true, ids: ["read", "search"] };
		expect(suggestedTools(previous)).toEqual(["read", "search"]);
		expect(localSelectionSummary(previous, suggestedTools(previous))).toEqual({
			builtins: en.localTools.builtins.read,
			extensions: 1,
			overLimit: false,
		});
		const extras = Array.from({ length: 249 }, (_, i) => `mcp:${i}`);
		expect(localSelectionSummary(state, [...builtins, ...extras]).overLimit).toBe(false);
		expect(localSelectionSummary(state, [...builtins, ...extras, "saved"]).overLimit).toBe(true);
		local.disconnect();
	});

	it.each([true, false])("核验失败后恢复每次确认（已生效 %s）", async (automatic) => {
		const definition = { type: "function", name: "kit_local_write", description: "write", parameters: {} };
		const localTools = async ({ op }: { op: string }) => {
			if (op === "list") {
				return {
					workspace: "demo",
					tools: [{ id: "write", label: "write", kind: "file", description: "write", confirmation: true }],
				};
			}
			if (op === "bind") return { bindingId: "workspace-a", tools: [definition], confirm: [definition.name] };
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

		vi.useFakeTimers();
		try {
			await local.connect("", "");
			await controller.enable(["write"], automatic);
			await local.send("session", async (ack) => ack(["user-1"]));
			await vi.advanceTimersByTimeAsync(0);
			expect(controller.getSnapshot()).toMatchObject({ automatic, enabled: true });
			expect(permissionMode(controller.getSnapshot())).toBe(automatic ? "session" : "ask");
			failed = true;
			await vi.advanceTimersToNextTimerAsync();
			expect(controller.getSnapshot().error).toBeTruthy();
			expect(permissionMode(controller.getSnapshot())).toBe("ask");
			failed = false;
			await controller.retry();
			expect(controller.getSnapshot()).toMatchObject({ automatic: false, enabled: true, error: undefined });
			expect(permissionMode(controller.getSnapshot())).toBe("ask");
		} finally {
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
			if (op === "bind") return { bindingId: "workspace-a", tools: [definition], confirm: [definition.name] };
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
			expect(suggestedTools(local.controller.getSnapshot())).toEqual(["read", "write"]);
			await local.controller.enable(["write"], true);
			expect(fetchImpl).not.toHaveBeenCalled();
			local.prepareFirstSend("draft/id");
			local.controller.select("draft/id");
			await local.send("draft/id", async (ack) => ack(["user-1"]));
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
			await expect(local.send("draft/id", async (ack) => ack(["user-2"]))).resolves.toBeUndefined();
			expect(localToolStatus(local.controller.getSnapshot())).toBe("title");
			expect(localTools).toHaveBeenLastCalledWith({ op: "disconnect" });
		} finally {
			cleanup();
		}
	});

	it.each(["发送失败", "没有回执"])("草稿%s后结束等待，不认领旧清单请求", async (outcome) => {
		const definition = { type: "function", name: "kit_local_read", description: "read", parameters: {} };
		const localTools = async ({ op }: { op: string }) => {
			if (op === "list")
				return {
					workspace: "demo",
					tools: [{ id: "read", label: "read", kind: "file", description: "read", confirmation: false }],
				};
			if (op === "bind") return { bindingId: "workspace-b", tools: [definition], confirm: [] };
			return true;
		};
		browser({ role: "main", localTools });
		const old = { name: "kit_local_catalog", arguments: {}, call_id: "old", request_event_id: "old-request" };
		let pending = false;
		const fetchImpl = vi.fn<typeof fetch>(async () =>
			Response.json({ data: { mode: "preset", turn_event_id: "old-turn", pending: pending ? [old] : [] } }),
		);
		const local = createLocalWorkspace(
			createExampleClient(createRequest({ baseUrl: "https://api.example.test", fetchImpl })),
		);
		try {
			await local.connect("", "");
			await local.controller.enable(["read"], false);
			local.prepareFirstSend("draft");
			local.controller.select("draft");
			const sending = local.send("draft", async () => {
				pending = true;
				if (outcome === "发送失败") throw new Error("POST failed");
			});
			if (outcome === "发送失败") await expect(sending).rejects.toThrow("POST failed");
			else await sending;
			local.controller.refresh(true);
			await vi.waitFor(() => expect(localToolStatus(local.controller.getSnapshot())).toBe("paused"));
			expect(fetchImpl.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
		} finally {
			local.disconnect();
		}
	});

	it.each(["CLI", "桌面端"])("%s 旧绑定未返回标识，首发时明确提示升级并释放本机授权", async (kind) => {
		const desktop = kind === "桌面端";
		await i18n.changeLanguage(desktop ? "zh-CN" : "en");
		const hint = (desktop ? zh : en).localTools.errors.upgradeRequired;
		const calls: string[] = [];
		async function rpc({ op }: { op: string }) {
			calls.push(op);
			if (op === "configure") return true;
			if (op === "list")
				return {
					workspace: "demo",
					tools: [{ id: "write", kind: "file", label: "Write", description: "write", confirmation: true }],
				};
			if (op === "bind")
				return {
					tools: [{ name: "kit_local_write", type: "function", description: "write", parameters: {} }],
					confirm: ["kit_local_write"],
				};
			return null;
		}
		browser(desktop ? { role: "main", localTools: rpc } : undefined);
		vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
			url.endsWith("/connect")
				? Response.json({ token: "synthetic" })
				: Response.json({ data: await rpc(JSON.parse(String(init.body))) }),
		);
		const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ data: { mode: "preset", pending: [] } }));
		const local = createLocalWorkspace(
			createExampleClient(createRequest({ baseUrl: "https://api.example.test", fetchImpl })),
		);
		try {
			await local.connect("47329", "01234567");
			await local.controller.enable(["write"], true);
			const target = { location: "local", path: "TODO.md", source: "inferred" } as const;
			local.prepareFirstSend("old", target);
			local.controller.select("old");
			const dispatch = vi.fn(async () => {});
			await expect(local.send("old", dispatch, target)).rejects.toThrow(hint);
			const state = local.controller.getSnapshot();
			expect(state).toMatchObject({ errorCode: "upgradeRequired", connected: false, enabled: false, automatic: false });
			expect(localToolError(state)).toBe(hint);
			expect(() => checkWriteTarget(target, state)).toThrow(hint);
			expect(calls).toEqual([...(desktop ? ["configure"] : []), "list", "bind", "disconnect"]);
			expect(dispatch).not.toHaveBeenCalled();
			expect(fetchImpl.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
		} finally {
			local.disconnect();
		}
	});

	it.each([
		["zh-CN", "消息未发送", "继续普通聊天", "使用新版 Kit 发布的智能体开启新会话"],
		[
			"en",
			"Message not sent",
			"Continue chatting without them",
			"start a new conversation with an agent published with the latest Kit",
		],
	])("旧 Agent 首次授权失败明确提示，普通重发无需再连接（%s）", async (locale, sendHint, settingsHint, upgradeHint) => {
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
		const dispatch = vi.fn(async (ack: (ids: readonly string[]) => void) => ack(["user-1"]));
		const first = local.send("legacy", dispatch);
		await expect(first).rejects.toBeInstanceOf(LocalToolsSendError);
		await expect(first).rejects.toThrow(sendHint);
		await expect(first).rejects.toThrow(upgradeHint);
		const state = local.controller.getSnapshot();
		expect(localToolStatus(state)).toBe("unsupported");
		expect(localToolError(state)).toContain(settingsHint);
		expect(localToolError(state)).toContain(upgradeHint);
		expect(dispatch).not.toHaveBeenCalled();
		await expect(local.send("legacy", dispatch)).resolves.toBeUndefined();
		expect(dispatch).toHaveBeenCalledOnce();
		expect(localTools.mock.calls.some(([input]) => input.op === "bind")).toBe(false);
		local.disconnect();
	});

	it.each([
		["/Users/private-name/my project/", "my project"],
		["C:\\private-name\\项目\\", "项目"],
		["\\\\private-name\\share\\report", "report"],
		["/private-name/\u202Eproject", "project"],
		["C:\\", ""],
		["/", ""],
	])("工作目录只显示目录名 %s", (workspace, expected) => {
		expect(localWorkspaceName({ workspace })).toBe(expected);
	});

	it("重开会话后不能补认旧清单，停止后恢复普通聊天", async () => {
		browser();
		await i18n.changeLanguage("zh-CN");
		const call = { name: "kit_local_catalog", arguments: {}, call_id: "call-1", request_event_id: "event-1" };
		let pending = true;
		const fetchImpl = async () =>
			Response.json({
				data: { mode: "preset", turn_event_id: "user-1", catalogs: [], pending: pending ? [call] : [] },
			});
		const local = createLocalWorkspace(
			createExampleClient(createRequest({ baseUrl: "https://api.example.test", fetchImpl })),
		);
		local.controller.select("waiting");
		await vi.waitFor(() => expect(localToolStatus(local.controller.getSnapshot())).toBe("resend"));
		expect(localToolWaiting(local.controller.getSnapshot())).toContain("无法核实本轮原有的本机授权");
		await local.controller.cancel(async () => {
			pending = false;
		});
		expect(localToolStatus(local.controller.getSnapshot())).toBe("title");
		await expect(local.send("waiting", async (ack) => ack(["user-2"]))).resolves.toBeUndefined();
		local.disconnect();
	});
});
