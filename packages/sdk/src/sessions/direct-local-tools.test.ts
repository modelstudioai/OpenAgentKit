import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type EventsPage,
	KitError,
	kitLocalFunctions,
	type LocalToolCall,
	type LocalToolOutput,
	type LocalToolState,
	type WriteTarget,
} from "../protocol/index.ts";
import { createLocalToolsController } from "./local-tools.ts";

const all = kitLocalFunctions().slice(2);
const write = (content = "第一版") => action("kit_local_write", { path: "note.md", content });
const read = () => action("kit_local_read", { path: "note.md" });
const protectedTarget = { location: "local", path: "note.md", source: "inferred" } as const;
function action(name: string, args: LocalToolCall["arguments"], call_id = name): LocalToolCall {
	return { request_event_id: `req-${call_id}`, session_thread_id: "thrd_demo", call_id, name, arguments: args };
}

function setup(target?: WriteTarget, tools = all) {
	const state: LocalToolState = {
		mode: "preset",
		write_protection: "approval",
		turn_event_id: "turn",
		write_target: target,
		pending: [],
	};
	const execute = vi.fn(async (_request: unknown) => ({ output: "已执行", is_error: false }));
	const submit = vi.fn(async (_id: string, _result: LocalToolOutput) => ({ event_ids: ["ack"] }));
	const client = {
		listEvents: vi.fn(async (): Promise<EventsPage> => ({ data: [], next_page_token: null })),
		supports: () => true,
		localTools: vi.fn(async () => structuredClone(state)),
		submitLocalToolOutput: submit,
	};
	let serial = 0;
	const bindings: unknown[] = [];
	const host = {
		async request(input: unknown) {
			switch ((input as { op: string }).op) {
				case "list":
					return { workspace: "demo", tools: [] };
				case "bind":
					bindings.push(input);
					return {
						bindingId: String(++serial),
						inferredWriteProtection: true,
						tools,
						confirm: tools
							.filter((tool) => /^kit_local_(write|edit|shell|mcp_|skill_run_)/.test(tool.name))
							.map((tool) => tool.name),
					};
				case "execute":
					return execute(input);
				default:
					return null;
			}
		},
	};
	const controller = createLocalToolsController(client, host);
	const enable = (automatic = false) =>
		controller.enable(
			tools.map((tool) => tool.name.slice(10)),
			automatic,
		);
	async function start(automatic = false, ids = ["turn"]) {
		await controller.connect();
		await enable(automatic);
		const receive = await controller.beforeSend("session", target);
		receive(ids);
		await vi.advanceTimersByTimeAsync(0);
	}
	async function dispatch(call: LocalToolCall) {
		state.pending = [call];
		controller.refresh(true);
		await vi.advanceTimersByTimeAsync(0);
	}
	async function nextTurn(id: string) {
		state.pending = [];
		state.turn_event_id = id;
		const ack = await controller.beforeSend("session", target);
		ack([id]);
		await vi.advanceTimersByTimeAsync(0);
	}
	return { controller, start, nextTurn, dispatch, enable, state, execute, submit, bindings, client };
}

describe("本机固定工具直调", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("待办归属不明时暂停并提示停止后重发，空列表不能维持自动授权", async () => {
		const f = setup();
		await f.start(true);
		f.state.turn_unconfirmed = true;
		f.state.turn_event_id = undefined;
		f.controller.refresh(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(f.controller.getSnapshot()).toMatchObject({
			errorCode: "targetChanged",
			permission: "ask",
			automatic: false,
			error: expect.stringContaining("停止本轮"),
		});
		delete f.state.turn_unconfirmed;
		f.state.turn_event_id = "turn";
		await f.dispatch(read());
		expect(f.execute).not.toHaveBeenCalled();
		expect(f.submit).not.toHaveBeenCalled();
		f.controller.dispose();
	});

	it.each([
		["读文件", [read()]],
		["终端", [action("kit_local_shell", { command: "pwd" })]],
		["清单和直接调用同批", [action("kit_local_catalog", {}), write()]],
	] as const)("%s 在首次发题前未授权，补连时不能执行", async (_, pending) => {
		const f = setup();
		const acknowledge = await f.controller.beforeSend("session");
		f.state.pending = [...pending];
		acknowledge(["turn"]);
		await vi.advanceTimersByTimeAsync(0);
		expect(f.controller.getSnapshot()).toMatchObject({ awaitingConnection: true, waitingReason: "direct" });
		await f.controller.connect();
		await f.enable();
		await vi.advanceTimersByTimeAsync(0);
		expect(f.controller.getSnapshot()).toMatchObject({ errorCode: "targetChanged", awaitingConnection: false });
		expect(f.controller.getSnapshot().waitingReason).toBeUndefined();
		expect(f.execute).not.toHaveBeenCalled();
		expect(f.submit).not.toHaveBeenCalled();
		f.controller.dispose();
	});

	it("清单缺少本轮凭据、仅有包装请求或已断开时，不提示仍能授权本轮", async () => {
		const f = setup();
		const acknowledge = await f.controller.beforeSend("session");
		acknowledge(["turn"]);
		await vi.advanceTimersByTimeAsync(0);
		const catalog = action("kit_local_catalog", {});
		f.state.turn_event_id = "foreign";
		await f.dispatch(catalog);
		expect(f.controller.getSnapshot().waitingReason).toBe("unbound");
		f.state.turn_event_id = "turn";
		await f.dispatch(action("kit_local_call", { name: "kit_local_mcp_stock", arguments: {} }));
		expect(f.controller.getSnapshot().waitingReason).toBe("unbound");
		await f.dispatch(catalog);
		expect(f.controller.getSnapshot().waitingReason).toBe("catalog");
		f.controller.disconnect();
		expect(f.controller.getSnapshot().waitingReason).toBe("unbound");
		f.controller.select("other");
		expect(f.controller.getSnapshot().waitingReason).toBeUndefined();
		f.controller.dispose();
	});

	it("直接读取不依赖清单，包装入口只保留扩展", async () => {
		const extension = { ...all[0]!, name: "kit_local_mcp_stock" };
		const f = setup(undefined, [...all, extension]);
		await f.start();
		await f.dispatch(read());
		expect(f.execute).toHaveBeenCalledWith(expect.objectContaining({ call: read(), approved: false }));
		const catalog = action("kit_local_catalog", {});
		await f.dispatch(catalog);
		const tools = JSON.parse(f.submit.mock.calls.at(-1)![1].output).tools;
		expect(tools).toEqual([extension]);
		f.state.catalogs = [
			{
				request_event_id: "req-wrapped",
				catalog_request_event_id: catalog.request_event_id,
				catalog_call_id: catalog.call_id,
				session_thread_id: catalog.session_thread_id,
			},
		];
		await f.dispatch(action("kit_local_call", { name: read().name, arguments: read().arguments }, "wrapped"));
		expect(f.submit.mock.calls.at(-1)?.[1]).toMatchObject({ is_error: true, call_id: "wrapped" });
		expect(f.execute).toHaveBeenCalledOnce();
	});

	it("受保护轮即便开启全自动也要批准，已确认的正文去重，二次变更重新审批", async () => {
		const f = setup(protectedTarget);
		await f.start(true);
		await f.dispatch(write());
		expect(f.controller.getSnapshot().pending).toEqual(write());
		await f.controller.decide(true);
		await f.dispatch(action(write().name, write().arguments, "duplicate"));
		expect(f.submit.mock.calls.at(-1)?.[1]).toMatchObject({
			call_id: "duplicate",
			output: expect.stringContaining("重复请求未执行"),
		});
		await f.dispatch(action(write().name, write("第二版").arguments, "change"));
		expect(f.controller.getSnapshot().pending?.call_id).toBe("change");
		await f.controller.decide(true);
		expect(f.execute).toHaveBeenCalledTimes(2);
	});

	it("普通 Shell 可拒绝，受保护轮不能借 Shell 绕行", async () => {
		const shell = action("kit_local_shell", { command: "pwd" });
		const f = setup();
		await f.start();
		await f.dispatch(shell);
		expect(f.controller.getSnapshot().pending?.name).toBe(shell.name);
		await f.controller.decide(false);
		expect(f.execute).not.toHaveBeenCalled();
		expect(f.submit.mock.calls[0]?.[1]).toMatchObject({ is_error: true });
		const protectedTurn = setup(protectedTarget);
		await protectedTurn.start(true);
		await protectedTurn.dispatch(shell);
		expect(protectedTurn.execute).not.toHaveBeenCalled();
		expect(protectedTurn.submit.mock.calls[0]?.[1]).toMatchObject({ is_error: true });
	});

	it("缺读取授权、声明漂移和参数异常时均不执行", async () => {
		const variants = [
			{ tools: all.slice(1), request: read() },
			{ tools: [{ ...all[0]!, parameters: {} }], request: read() },
			{ tools: all, request: action(read().name, { path: "note.md", extra: "unknown" }) },
		];
		for (const { tools, request } of variants) {
			const f = setup(undefined, tools);
			await f.start();
			await f.dispatch(request);
			expect(f.execute).not.toHaveBeenCalled();
			expect(f.submit.mock.calls[0]?.[1]).toMatchObject({ is_error: true });
		}
	});

	it.each(["换绑", "消息回执缺失", "轮次变化", "声明不再受支持"])("%s 时旧读取不能执行", async (scenario) => {
		const f = setup();
		await f.start(false, scenario === "消息回执缺失" ? [] : ["turn"]);
		if (scenario === "换绑") {
			await f.enable();
			await vi.advanceTimersByTimeAsync(0);
		}
		if (scenario === "轮次变化") f.state.turn_event_id = "another";
		if (scenario === "声明不再受支持") f.state.mode = "unsupported";
		await f.dispatch(read());
		expect(f.execute).not.toHaveBeenCalled();
		expect(f.controller.getSnapshot().errorCode).toBe(scenario === "声明不再受支持" ? "unsupported" : "targetChanged");
	});

	it("批准前改动参数就停止，不能复用原审批", async () => {
		const f = setup(protectedTarget);
		await f.start();
		await f.dispatch(write());
		f.state.pending = [write("篡改")];
		await f.controller.decide(true);
		expect(f.execute).not.toHaveBeenCalled();
		expect(f.controller.getSnapshot().errorCode).toBe("stale");
	});
});

describe("本机执行权限按已核实的授权和轮次生效", () => {
	const command = (id: string) => action("kit_local_shell", { command: "pwd" }, id);
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("连接和启用分开，预选本轮只授权下一条消息，运行状态切换不提前撤权", async () => {
		const f = setup();
		const c = f.controller;
		expect(c.setPermission("session")).toBe(false);
		await c.connect();
		expect(c.setPermission("turn")).toBe(false);
		await f.enable();
		expect(c.getSnapshot()).toMatchObject({ permission: "ask", automatic: false });
		expect(c.setPermission("turn")).toBe(true);
		c.finishTurn();
		await f.nextTurn("first");
		expect(f.bindings).toEqual([expect.objectContaining({ automatic: false })]);
		await f.dispatch(write());
		f.state.pending = [];
		c.refresh(false);
		await vi.advanceTimersByTimeAsync(0);
		expect(c.getSnapshot()).toMatchObject({ permission: "turn", automatic: true });
		await f.dispatch(command("same-turn"));
		expect(f.execute).toHaveBeenCalledTimes(2);
		for (const [request] of f.execute.mock.calls) expect(request).toMatchObject({ approved: true });
		c.finishTurn();
		expect(c.getSnapshot()).toMatchObject({ permission: "ask", automatic: false });
		await f.dispatch(command("late"));
		expect(c.getSnapshot().pending).toBeUndefined();
		await f.nextTurn("second");
		await f.dispatch(command("other"));
		expect(c.getSnapshot().pending).toEqual(command("other"));
		expect(f.execute).toHaveBeenCalledTimes(2);
		c.dispose();
	});

	it.each(["turn", "session"] as const)("审批卡选择 %s，仅原调用通过远端复核后生效", async (mode) => {
		const f = setup();
		const c = f.controller;
		await f.start();
		await f.dispatch(write());
		expect(c.setPermission(mode)).toBe(false);
		await c.decide(mode, write("过期卡片"));
		expect(c.getSnapshot()).toMatchObject({ permission: "ask", pending: write() });
		expect(f.execute).not.toHaveBeenCalled();
		await c.decide(mode, write());
		expect(c.getSnapshot()).toMatchObject({ permission: mode, automatic: true });
		await f.dispatch(command("second"));
		expect(f.execute).toHaveBeenCalledTimes(2);
		for (const [request] of f.execute.mock.calls) expect(request).toMatchObject({ approved: true });
		c.finishTurn();
		await f.nextTurn("other");
		await f.dispatch(command("third"));
		expect(f.execute).toHaveBeenCalledTimes(mode === "session" ? 3 : 2);
		expect(c.getSnapshot().permission).toBe(mode === "session" ? "session" : "ask");
		c.dispose();
	});

	it("单次决定不升级，拒绝不会执行；审批中换参或降级都不能沿用决定", async () => {
		const f = setup();
		const c = f.controller;
		await f.start();
		await f.dispatch(write());
		await c.decide(true, write());
		expect(c.getSnapshot().permission).toBe("ask");
		await f.dispatch(command("denied"));
		await c.decide(false, command("denied"));
		expect(f.submit.mock.calls.at(-1)?.[1].is_error).toBe(true);
		await f.dispatch(command("race"));
		const checking = c.decide("session", command("race"));
		c.setPermission("ask");
		await checking;
		expect(c.getSnapshot().pending).toEqual(command("race"));
		f.state.pending = [action("kit_local_shell", { command: "other" }, "race")];
		await c.decide("turn", command("race"));
		expect(c.getSnapshot()).toMatchObject({ errorCode: "stale", permission: "ask" });
		expect(c.setPermission("session")).toBe(false);
		expect(f.execute).toHaveBeenCalledOnce();
		c.dispose();
	});

	it("本轮授权未收到结束事件也不跨消息，未受理消息重发仍需逐次确认", async () => {
		for (const ids of [[], ["one"], ["one", "two"]]) {
			const f = setup();
			const c = f.controller;
			await c.connect();
			await f.enable();
			c.setPermission("turn");
			const ack = await c.beforeSend("session");
			ack(ids);
			await vi.advanceTimersByTimeAsync(0);
			if (ids.length !== 1) expect(c.getSnapshot().permission).toBe("ask");
			await f.nextTurn("new");
			await f.dispatch(write());
			expect(c.getSnapshot()).toMatchObject({ permission: "ask", pending: write() });
			expect(f.execute).not.toHaveBeenCalled();
			c.dispose();
		}
	});

	it.each(["turn", "session"] as const)("提升到 %s 后，推断位置、重复写入、改目标及终端限制仍优先", async (mode) => {
		const f = setup(protectedTarget);
		const c = f.controller;
		await f.start();
		await f.dispatch(write());
		await c.decide(mode, write());
		await f.dispatch(action(write().name, write().arguments, "duplicate"));
		expect(f.execute).toHaveBeenCalledOnce();
		await f.dispatch(action(write().name, write("第二版").arguments, "edit"));
		expect(c.getSnapshot().pending?.call_id).toBe("edit");
		await c.decide(true);
		await f.dispatch(command("shell"));
		expect(f.submit.mock.calls.at(-1)?.[1]).toMatchObject({ is_error: true });
		await f.dispatch(action(write().name, { path: "other.md", content: "no" }, "wrong"));
		expect(f.submit.mock.calls.at(-1)?.[1]).toMatchObject({ is_error: true });
		expect(f.execute).toHaveBeenCalledTimes(2);
		c.dispose();
	});

	it("宿主始终绑定为逐次确认，兼容旧开关并可随时降级，替换授权后不能沿用", async () => {
		const f = setup();
		const c = f.controller;
		await f.start(true);
		expect(c.getSnapshot().permission).toBe("session");
		await f.dispatch(command("legacy"));
		expect(f.execute.mock.calls[0]?.[0]).toMatchObject({ approved: true });
		c.setPermission("ask");
		await f.dispatch(command("manual"));
		expect(c.getSnapshot().pending?.call_id).toBe("manual");
		await c.decide("session");
		c.finishTurn();
		f.state.pending = [];
		await f.enable(false);
		expect(c.getSnapshot()).toMatchObject({ permission: "ask", automatic: false });
		expect(f.bindings).toHaveLength(2);
		for (const input of f.bindings) expect(input).toMatchObject({ automatic: false });
		c.setPermission("session");
		c.select("next");
		expect(c.getSnapshot()).toMatchObject({ permission: "ask", enabled: false });
		c.dispose();
	});

	it("已授权扩展仍逐轮核实名单与包装参数，权限实现只批准匹配的 MCP 和脚本调用", async () => {
		const extensions = ["kit_local_mcp_stock", "kit_local_skill_run_report"].map((name) => ({
			...all[0]!,
			name,
			parameters: { type: "object" },
		}));
		const f = setup(undefined, [...all, ...extensions]);
		await f.controller.connect();
		await f.enable();
		expect(f.controller.setPermission("session")).toBe(true);
		await f.nextTurn("extensions");
		const catalog = action("kit_local_catalog", {});
		await f.dispatch(catalog);
		for (const { name } of extensions) {
			const wrapped = action("kit_local_call", { name, arguments: {} }, name);
			f.state.catalogs = [
				{
					request_event_id: wrapped.request_event_id,
					catalog_request_event_id: catalog.request_event_id,
					catalog_call_id: catalog.call_id,
					session_thread_id: catalog.session_thread_id,
				},
			];
			await f.dispatch(wrapped);
			expect(f.execute.mock.calls.at(-1)?.[0]).toMatchObject({ approved: true, call: { name } });
		}
		f.state.catalogs = [];
		await f.dispatch(action("kit_local_call", { name: extensions[0]!.name, arguments: {} }, "unverified"));
		expect(f.execute).toHaveBeenCalledTimes(2);
		expect(f.submit.mock.calls.at(-1)?.[1]).toMatchObject({ is_error: true });
		expect(f.controller.getSnapshot().permission).toBe("ask");
		f.controller.dispose();
	});

	it("未确认的旧发送和迟到的决定不能携带权限到下一轮", async () => {
		const f = setup();
		const c = f.controller;
		await c.connect();
		await f.enable();
		c.setPermission("session");
		const previous = await c.beforeSend("session");
		await f.nextTurn("new");
		previous(["late"]);
		await f.dispatch(write());
		expect(c.getSnapshot()).toMatchObject({ permission: "ask", pending: write() });
		const checking = c.decide("session", write());
		c.finishTurn();
		await checking;
		expect(f.execute).not.toHaveBeenCalled();
		expect(c.getSnapshot().permission).toBe("ask");
		expect(c.getSnapshot().errorCode).toBeUndefined();
		c.dispose();
	});

	it.each(["执行失败", "回执缺失", "回填失败"] as const)(
		"%s 时撤销快捷授权，恢复不能自动执行下一条",
		async (failure) => {
			const f = setup();
			const c = f.controller;
			await f.start();
			await f.dispatch(write());
			if (failure === "执行失败") f.execute.mockResolvedValueOnce({ output: "failed", is_error: true });
			if (failure === "回执缺失") f.submit.mockResolvedValueOnce({ event_ids: [] });
			if (failure === "回填失败") f.submit.mockRejectedValueOnce(new Error("offline"));
			await c.decide("session", write());
			expect(c.getSnapshot()).toMatchObject({ permission: "ask", automatic: false });
			if (failure === "回填失败") await c.retry();
			await f.nextTurn("other");
			await f.dispatch(command("new"));
			expect(c.getSnapshot().pending?.call_id).toBe("new");
			expect(f.execute).toHaveBeenCalledOnce();
			c.dispose();
		},
	);
	it.each(["中断", "断开", "上游撤销"] as const)("%s 时撤销会话权限", async (failure) => {
		const f = setup();
		const c = f.controller;
		await f.start(true);
		if (failure === "中断") await c.cancel();
		if (failure === "断开") c.disconnect();
		if (failure === "上游撤销") {
			f.state.mode = "unsupported";
			c.refresh();
			await vi.advanceTimersByTimeAsync(0);
		}
		expect(c.getSnapshot()).toMatchObject({ permission: "ask", automatic: false });
		c.dispose();
	});
});

describe("短暂查询和提交故障的恢复边界", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});
	it.each([undefined, "thrd_main"])("同一终端请求的主线程别名交替出现时只执行一次（起始 %s）", async (thread) => {
		const f = setup();
		await f.start(true);
		const command = { ...action("kit_local_shell", { command: "pwd" }), session_thread_id: thread };
		await f.dispatch(command);
		await f.dispatch({ ...command, session_thread_id: thread ? undefined : "thrd_main" });
		expect(f.execute).toHaveBeenCalledOnce();
		expect(f.submit).toHaveBeenCalledOnce();
		expect(f.submit.mock.calls[0]![1].session_thread_id).toBe(thread);
		await f.dispatch({ ...command, session_thread_id: "thrd_other" });
		expect(f.execute).toHaveBeenCalledTimes(2);
		f.controller.dispose();
	});

	it("审批复核与回填重试可识别主线程别名，保留第一次提交的原始身份", async () => {
		const f = setup();
		await f.start();
		const old = { ...write(), session_thread_id: undefined };
		const current = { ...write(), session_thread_id: "thrd_main" };
		await f.dispatch(old);
		f.state.pending = [current];
		f.submit.mockRejectedValueOnce(new Error("offline"));
		await f.controller.decide(true, old);
		expect(f.controller.getSnapshot().errorCode).toBe("receipt");
		f.state.pending = [old];
		await f.controller.retry();
		expect(f.controller.getSnapshot().errorCode).toBeUndefined();
		expect(f.execute).toHaveBeenCalledOnce();
		expect(f.submit.mock.calls.map(([, output]) => output.session_thread_id)).toEqual(["thrd_main", "thrd_main"]);
		f.controller.dispose();
	});
	it("版本暂不可读只补查快照，保留绑定并撤销自动权限和原批准", async () => {
		const f = setup();
		await f.start();
		await f.dispatch(write());
		f.client.localTools.mockRejectedValueOnce(new KitError("provider_error", "暂不可读", { retryable: true }));
		await f.controller.decide("session", write());
		expect(f.controller.getSnapshot()).toMatchObject({
			connected: true,
			enabled: true,
			permission: "ask",
			errorCode: "remote",
		});
		await vi.advanceTimersByTimeAsync(1001);
		expect(f.controller.getSnapshot()).toMatchObject({ pending: write(), permission: "ask" });
		expect(f.controller.getSnapshot().error).toBeUndefined();
		expect(f.bindings).toHaveLength(1);
		expect(f.execute).not.toHaveBeenCalled();
		f.controller.dispose();
	});
	it("前一轮的版本查询迟到报错，不撤销下一轮刚确认的权限", async () => {
		const f = setup();
		await f.start();
		let reject!: (e: Error) => void;
		f.client.localTools.mockImplementationOnce(
			() =>
				new Promise<LocalToolState>((_, fail) => {
					reject = fail;
				}),
		);
		f.controller.refresh(true);
		f.controller.finishTurn();
		expect(f.controller.setPermission("turn")).toBe(true);
		await f.nextTurn("turn-b");
		reject(new KitError("provider_error", "暂不可读", { retryable: true }));
		await vi.advanceTimersByTimeAsync(0);
		expect(f.controller.getSnapshot().errorCode).toBeUndefined();
		expect(f.controller.getSnapshot().permission).toBe("turn");
		await f.dispatch(write());
		expect(f.execute).toHaveBeenCalledOnce();
		f.controller.dispose();
	});
	it("持续查询失败仅有限退避，断开后不复活", async () => {
		const f = setup();
		await f.start(true);
		f.client.localTools.mockClear().mockRejectedValue(new KitError("provider_error", "暂不可读", { retryable: true }));
		f.controller.refresh();
		await vi.advanceTimersByTimeAsync(60000);
		expect(f.client.localTools).toHaveBeenCalledTimes(4);
		expect(f.controller.getSnapshot()).toMatchObject({ enabled: true, permission: "ask", errorCode: "remote" });
		f.controller.disconnect();
		await vi.advanceTimersByTimeAsync(60000);
		expect(f.client.localTools).toHaveBeenCalledTimes(4);
	});
	const a = read();
	const b = action("kit_local_read", { path: "next.md" }, "second");
	const user = { type: "message", role: "user", event_id: "turn" } as const;
	const request = {
		event_id: a.request_event_id,
		type: "function_call",
		role: "assistant",
		metadata: { thread_id: a.session_thread_id },
		content: [{ type: "data", data: { call_id: a.call_id, name: a.name, arguments: a.arguments } }],
	} as const;
	const reply = {
		event_id: "result-a",
		type: "function_call_output",
		role: "tool",
		metadata: { thread_id: a.session_thread_id },
		content: [{ type: "data", data: { call_id: a.call_id, output: "已执行" } }],
	} as const;
	it.each([[], [" "], ["turn"], [a.request_event_id], ["first", "second"]].map((event_ids) => ({ event_ids })))(
		"缺少唯一输出身份 $event_ids 时只核对历史，不能重交或越过缺失回执",
		async ({ event_ids }) => {
			const f = setup();
			await f.start(true);
			f.submit.mockResolvedValueOnce({ event_ids });
			await f.dispatch(a);
			expect(f.controller.getSnapshot()).toMatchObject({ errorCode: "receipt", permission: "ask" });
			await f.controller.retry();
			expect(f.controller.getSnapshot().errorCode).toBe("receipt");
			expect(f.submit).toHaveBeenCalledOnce();
			f.state.pending = [b];
			f.client.listEvents.mockResolvedValue({
				data: [user, { ...request, content: [...request.content] }, { ...reply, content: [...reply.content] }],
				next_page_token: null,
			});
			await f.controller.retry();
			expect(f.controller.getSnapshot().errorCode).toBeUndefined();
			await vi.advanceTimersByTimeAsync(510);
			expect(f.submit.mock.calls.map(([, o]) => o.call_id)).toEqual([a.call_id, b.call_id]);
			expect(f.execute).toHaveBeenCalledTimes(2);
			f.controller.dispose();
		},
	);
	async function lost() {
		const f = setup();
		await f.start();
		f.submit.mockRejectedValueOnce(new Error("回包丢失"));
		await f.dispatch(a);
		f.state.pending = [b];
		expect(f.controller.getSnapshot().errorCode).toBe("receipt");
		return f;
	}
	it.each(["同轮引导", "新一轮", "新轮无用户回显"])("分页核对回执时仅沿用同轮原请求身份：%s", async (scenario) => {
		const f = await lost();
		const hint = { ...user, event_id: "hint", metadata: { kit_delivery: "next_turn", event_status: "completed" } };
		const next =
			scenario === "同轮引导"
				? [hint]
				: [
						{ type: "session_status", event_id: "end", metadata: { status: "idle", stop_reason: "end_turn" } },
						...(scenario === "新一轮" ? [hint] : []),
						{ type: "session_status", event_id: "start", metadata: { status: "running" } },
					];
		f.client.listEvents
			.mockResolvedValueOnce({
				data: [user, { ...request, content: [...request.content] }, next[0]!],
				next_page_token: "p2",
			})
			.mockResolvedValueOnce({
				data: [...next.slice(1), { ...reply, content: [...reply.content] }],
				next_page_token: null,
			});
		await f.controller.retry();
		await vi.advanceTimersByTimeAsync(501);
		const same = scenario === "同轮引导";
		expect(f.controller.getSnapshot().errorCode).toBe(same ? undefined : "receipt");
		expect(f.submit.mock.calls.map(([, o]) => o.call_id)).toEqual(same ? [a.call_id, b.call_id] : [a.call_id]);
		expect(f.execute).toHaveBeenCalledTimes(same ? 2 : 1);
		f.controller.dispose();
	});
	it.each(["steer", "next_turn", "pending", "canceled"])(
		"HTTP 回执丢失，%s 不把未投递项误判为新轮",
		async (delivery) => {
			const metadata =
				delivery === "steer" || delivery === "next_turn"
					? { kit_delivery: delivery }
					: { kit_delivery: "next_turn", ma_delivery: delivery };
			const f = await lost();
			f.client.listEvents.mockResolvedValue({
				data: [
					user,
					{ ...user, event_id: "additional", metadata },
					{ ...request, content: [...request.content] },
					{ ...reply, content: [...reply.content] },
				],
				next_page_token: null,
			});
			await f.controller.retry();
			await vi.advanceTimersByTimeAsync(501);
			const sameTurn = delivery !== "next_turn";
			expect(f.controller.getSnapshot().errorCode).toBe(sameTurn ? undefined : "receipt");
			expect(f.submit.mock.calls.map(([, o]) => o.call_id)).toEqual(sameTurn ? [a.call_id, b.call_id] : [a.call_id]);
			expect(f.execute).toHaveBeenCalledTimes(sameTurn ? 2 : 1);
			f.controller.dispose();
		},
	);
	it("A 的 HTTP 回包丢失但原输出已入历史，人工核对分页后只执行 B", async () => {
		const f = await lost();
		f.client.listEvents
			.mockResolvedValueOnce({
				data: [{ ...user, event_id: "older" }, user, { ...request, content: [...request.content] }],
				next_page_token: "p2",
			})
			.mockResolvedValueOnce({ data: [{ ...reply, content: [...reply.content] }], next_page_token: null });
		await f.controller.retry();
		expect(f.controller.getSnapshot().errorCode).toBeUndefined();
		expect(f.client.listEvents.mock.calls).toMatchObject([
			["session", { limit: 100 }],
			["session", { pageToken: "p2" }],
		]);
		await vi.advanceTimersByTimeAsync(501);
		expect(f.execute).toHaveBeenCalledTimes(2);
		expect(f.submit.mock.calls.map(([, o]) => o.call_id)).toEqual([a.call_id, b.call_id]);
		f.controller.dispose();
	});
	it.each([
		"身份冲突",
		"与用户事件重号",
		"无效游标",
		"缺原轮",
		"缺失",
		"其他线程",
		"不同内容",
		"不同参数",
		"迟到",
		"多条回执",
		"下一轮",
		"中断",
		"游标重复",
	])("回执%s时不推断成功，不再次执行或回填", async (reason) => {
		const f = await lost();
		const page: EventsPage = JSON.parse(JSON.stringify({ data: [request, reply], next_page_token: null }));
		switch (reason) {
			case "缺失":
				page.data.pop();
				break;
			case "其他线程":
				page.data[1]!.metadata = { thread_id: "thrd_other" };
				break;
			case "身份冲突":
				page.data[1]!.metadata = { thread_id: a.session_thread_id, call_id: b.call_id };
				break;
			case "与用户事件重号":
				page.data[1]!.event_id = "turn";
				break;
			case "无效游标":
				page.next_page_token = "";
				break;
			case "不同内容":
				page.data[1]!.content = [{ type: "data", data: { call_id: a.call_id, output: "其他" } }];
				break;
			case "不同参数":
				page.data[0]!.content = [{ type: "data", data: { call_id: a.call_id, name: a.name, arguments: b.arguments } }];
				break;
			case "迟到":
				page.data.reverse();
				break;
			case "多条回执":
				page.data.push({ ...page.data[1]!, event_id: "another" });
				break;
			case "下一轮":
				page.data.push({ type: "message", role: "user", event_id: "next" });
				break;
			case "中断":
				page.data.push({ type: "interrupt", role: "user", event_id: "stop" });
				break;
			case "游标重复":
				page.next_page_token = "same";
				break;
		}
		if (reason !== "缺原轮") page.data.unshift(user);
		f.client.listEvents.mockResolvedValue(page);
		await f.controller.retry();
		await vi.advanceTimersByTimeAsync(5000);
		expect(f.controller.getSnapshot().errorCode).toBe("receipt");
		expect(f.execute).toHaveBeenCalledTimes(1);
		expect(f.submit).toHaveBeenCalledTimes(1);
		f.controller.dispose();
	});
});
