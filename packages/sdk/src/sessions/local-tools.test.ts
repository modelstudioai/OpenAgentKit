import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	KitError,
	kitLocalFunctions,
	type LocalToolCall,
	type LocalToolDefinition,
	type LocalToolOutput,
	type LocalToolState,
	type WriteTarget,
} from "../protocol/index.ts";
import { createLocalToolsController } from "./local-tools.ts";

const tool = (name: string): LocalToolDefinition => kitLocalFunctions().find((t) => t.name === name)!;
const write = tool("kit_local_write");
const extension = { ...write, name: "kit_local_mcp_test" };
const call: LocalToolCall = {
	request_event_id: "event-one",
	call_id: "call-one",
	session_thread_id: "thread-a",
	name: write.name,
	arguments: { path: "notes.txt", content: "test" },
};

const wrapped: LocalToolCall = { ...call, name: "kit_local_call", arguments: { name: extension.name, arguments: {} } };
const catalog: LocalToolCall = {
	...call,
	request_event_id: "catalog-one",
	call_id: "catalog",
	name: "kit_local_catalog",
	arguments: {},
};

function fixture(mode: LocalToolState["mode"] = "preset") {
	const remote: LocalToolState = { pending: [], mode, turn_event_id: "turn-a" };
	let serial = 0;
	const bind = vi.fn(() => ({ bindingId: `auth-${++serial}`, tools: [write], confirm: [write.name] }));
	const client = {
		supports: () => true,
		localTools: vi.fn(
			async (): Promise<LocalToolState> =>
				structuredClone({
					...remote,
					catalogs:
						remote.catalogs ??
						remote.pending
							.filter((c) => c.name === "kit_local_call")
							.map((c) => ({
								request_event_id: c.request_event_id,
								catalog_request_event_id: catalog.request_event_id,
								catalog_call_id: catalog.call_id,
								session_thread_id: catalog.session_thread_id,
							})),
				}),
		),
		submitLocalToolOutput: vi.fn(async (_id: string, _output: LocalToolOutput) => ({ event_ids: ["output"] })),
	};
	const run = vi.fn(async (_req: unknown) => ({ output: "done", is_error: false }));
	const cancel = vi.fn(async (_req: unknown) => null);
	const host = {
		async request(input: unknown) {
			switch ((input as { op: string }).op) {
				case "list":
					return {
						workspace: "test",
						tools: [{ kind: "file", id: "write", label: "写", description: "写", confirmation: true }],
					};
				case "bind":
					return bind();
				case "execute":
					return run(input);
				case "cancel":
					return cancel(input);
				default:
					return null;
			}
		},
	};
	const controller = createLocalToolsController(client, host);
	async function start(automatic = false, target?: WriteTarget) {
		await controller.connect();
		await controller.enable(["write"], automatic);
		const ack = await controller.beforeSend("one", target);
		controller.select("one");
		ack(["turn-a"]);
		await vi.advanceTimersByTimeAsync(0);
	}
	async function dispatch(target: LocalToolCall) {
		remote.pending = [target];
		controller.refresh(true);
		await vi.advanceTimersByTimeAsync(0);
	}
	return { controller, start, remote, client, run, bind, cancel, dispatch };
}

describe("单轮写入位置", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	const read = tool("kit_local_read");
	const shell = tool("kit_local_shell");
	function another(id: string, path = "notes.txt"): LocalToolCall {
		return { ...call, request_event_id: id, call_id: id, arguments: { path, content: id } };
	}

	const inferred = { location: "local", path: "notes.txt", source: "inferred" } as const;
	const modern = { bindingId: "bound", inferredWriteProtection: true, tools: [write, read], confirm: [write.name] };

	it("全自动不借用其他动态主线程在同一绑定中提交的清单", async () => {
		const { remote, start, dispatch, run, client, bind } = fixture();
		bind.mockReturnValue({ bindingId: "bound", tools: [extension], confirm: [] });
		remote.pending = [{ ...catalog, session_thread_id: "thrd_A" }];
		await start(true);
		remote.catalogs = [
			{
				request_event_id: call.request_event_id,
				catalog_request_event_id: catalog.request_event_id,
				catalog_call_id: catalog.call_id,
				session_thread_id: "thrd_A",
			},
		];
		await dispatch({ ...wrapped, session_thread_id: "thrd_B" });
		expect(run).not.toHaveBeenCalled();
		expect(client.submitLocalToolOutput.mock.calls.at(-1)?.[1]).toMatchObject({
			call_id: call.call_id,
			is_error: true,
		});
	});

	it("同批新 ID 重复保存只审批一次，读回仍执行，各自回填；新轮重新审批", async () => {
		const { controller, remote, start, bind, dispatch, run, client } = fixture();
		bind.mockReturnValue(modern);
		remote.write_target = inferred;
		const again = { ...another("again"), arguments: { content: "test", path: "notes.txt" } };
		remote.pending = [call, again];
		await start(false, inferred);
		expect(controller.getSnapshot().pending).toEqual(call);
		await controller.decide(true);
		controller.refresh();
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().pending).toBeUndefined();
		expect(run).toHaveBeenCalledOnce();
		expect(client.submitLocalToolOutput.mock.calls.map(([, o]) => o)).toMatchObject([
			{ call_id: call.call_id, is_error: false, output: "done" },
			{
				call_id: "again",
				request_event_id: "again",
				is_error: false,
				output: expect.stringContaining("本次重复请求未执行"),
			},
		]);
		await dispatch({ ...another("verify"), name: read.name, arguments: { path: "notes.txt" } });
		expect(run).toHaveBeenCalledTimes(2);
		const next = { ...another("new"), arguments: call.arguments };
		remote.turn_event_id = "turn-b";
		remote.pending = [next];
		(await controller.beforeSend("one", inferred))(["turn-b"]);
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().pending).toEqual(next);
	});

	it("手选文件并已开全自动，二次修改仍需审核，A 到 B 再到 A 保留最后一次保存", async () => {
		const { controller, remote, start, dispatch, run } = fixture();
		remote.write_target = { location: "local", path: "notes.txt" };
		await start(true, remote.write_target);
		await dispatch(call);
		expect(run).toHaveBeenCalledOnce();
		for (const update of [
			{ ...another("second"), arguments: { path: "notes.txt", content: "test\n" } },
			{ ...another("third"), arguments: call.arguments },
		]) {
			await dispatch(update);
			expect(controller.getSnapshot().pending).toEqual(update);
			await controller.decide(true);
		}
		expect(run).toHaveBeenCalledTimes(3);
	});

	it("成功执行后回执缺少唯一身份，拒绝把重复调用当作执行成功", async () => {
		const { controller, remote, start, dispatch, run, client } = fixture();
		remote.write_target = { location: "local", path: "notes.txt" };
		await start(true, remote.write_target);
		client.submitLocalToolOutput.mockResolvedValueOnce({ event_ids: [] });
		await dispatch(call);
		await dispatch({ ...another("repeated"), arguments: call.arguments });
		expect(controller.getSnapshot()).toMatchObject({ errorCode: "receipt", permission: "ask" });
		expect(client.submitLocalToolOutput).toHaveBeenCalledOnce();
		expect(run).toHaveBeenCalledOnce();
	});

	it("写入执行后回填被定向中断，同轮新 ID 不得重写或冒充成功", async () => {
		const { controller, remote, start, dispatch, run, client } = fixture();
		remote.write_target = { location: "local", path: "notes.txt" };
		await start(true, remote.write_target);
		let finish!: () => void;
		client.submitLocalToolOutput.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = () => resolve({ event_ids: ["late"] });
			}),
		);
		await dispatch(call);
		controller.refresh(true, [call.request_event_id]);
		await vi.advanceTimersByTimeAsync(0);
		finish();
		await dispatch({ ...another("new"), arguments: call.arguments });
		expect(client.submitLocalToolOutput.mock.calls.at(-1)?.[1]).toMatchObject({ call_id: "new", is_error: true });
		expect(run).toHaveBeenCalledOnce();
	});

	it("绑定标识无效时撤销旧授权，不能靠重试接回待办，升级重连后可接收新一轮", async () => {
		const { controller, remote, run, client, bind, start, dispatch } = fixture();
		await start(true);
		bind.mockReturnValueOnce({ ...modern, bindingId: "   " });
		await expect(controller.enable(["write"], true)).rejects.toThrow("请升级并重启 CLI 或桌面端");
		expect(controller.getSnapshot()).toMatchObject({
			errorCode: "upgradeRequired",
			connected: false,
			enabled: false,
			automatic: false,
		});
		remote.pending = [call];
		await controller.retry();
		expect(run).not.toHaveBeenCalled();
		expect(client.submitLocalToolOutput).not.toHaveBeenCalled();
		expect(controller.getSnapshot().errorCode).toBe("upgradeRequired");
		remote.pending = [];
		remote.turn_event_id = "new-turn";
		await controller.connect();
		await controller.enable(["write"], false);
		await vi.advanceTimersByTimeAsync(0);
		const acknowledge = await controller.beforeSend("one");
		remote.pending = [catalog];
		acknowledge(["new-turn"]);
		await vi.advanceTimersByTimeAsync(0);
		await dispatch(another("next"));
		expect(controller.getSnapshot().pending?.call_id).toBe("next");
		expect(run).not.toHaveBeenCalled();
		controller.dispose();
	});

	it("自动判断本机目标需要当前写入授权和支持保护的宿主，手动选择可沿用原宿主", async () => {
		const { controller, bind, run } = fixture();
		await expect(controller.beforeSend("one", inferred)).rejects.toMatchObject({ code: "invalid_request" });
		await controller.connect();
		await controller.enable(["write"], true);
		await expect(controller.beforeSend("one", inferred)).rejects.toMatchObject({ code: "invalid_request" });
		await expect(controller.beforeSend("one", { location: "local", path: "notes.txt" })).resolves.toBeTypeOf(
			"function",
		);
		bind.mockReturnValue({ ...modern, tools: [read], confirm: [] });
		await controller.enable(["read"], true);
		await expect(controller.beforeSend("one", inferred)).rejects.toMatchObject({ code: "invalid_request" });
		expect(run).not.toHaveBeenCalled();
	});

	it("精确推断的本机路径即使全自动仍逐次确认，拒绝后不再写入", async () => {
		const { controller, remote, bind, start, dispatch, run, client } = fixture();
		bind.mockReturnValue(modern);
		remote.write_target = inferred;
		await start(true, inferred);
		await dispatch(call);
		expect(controller.getSnapshot().pending).toEqual(call);
		expect(run).not.toHaveBeenCalled();
		await controller.decide(true);
		expect(run).toHaveBeenCalledWith(
			expect.objectContaining({
				turnEventId: "turn-a",
				bindingId: "bound",
				writeTarget: inferred,
				call,
				approved: true,
			}),
		);
		const next = another("next");
		await dispatch(next);
		expect(controller.getSnapshot().pending).toEqual(next);
		await controller.decide(false);
		await dispatch(another("retry"));
		expect(client.submitLocalToolOutput.mock.calls.at(-1)?.[1]).toMatchObject({ call_id: "retry", is_error: true });
		expect(controller.getSnapshot().pending).toBeUndefined();
		expect(run).toHaveBeenCalledOnce();
	});

	it.each(["source", "path", "turn", "binding"] as const)(
		"推断目标在批准前丢失原有依据，不能继续执行 (%s)",
		async (missing) => {
			const { controller, remote, bind, start, dispatch, run } = fixture();
			bind.mockReturnValue(modern);
			remote.write_target = inferred;
			await start(true, inferred);
			await dispatch(call);
			if (missing === "source") remote.write_target = { location: "local", path: inferred.path };
			if (missing === "path") remote.write_target = { location: "local", source: "inferred" };
			if (missing === "turn") remote.turn_event_id = "other";
			if (missing === "binding") {
				bind.mockReturnValue({ ...modern, bindingId: "changed" });
				await controller.enable(["write"], true);
				await vi.advanceTimersByTimeAsync(0);
			}
			await controller.decide(true);
			expect(controller.getSnapshot().errorCode).toBe("targetChanged");
			expect(run).not.toHaveBeenCalled();
		},
	);

	it("自动判断为待确认时清单不返回扩展，模型直接请求写入也不能执行", async () => {
		const { controller, remote, bind, start, dispatch, run, client } = fixture();
		bind.mockReturnValue(modern);
		remote.write_target = { location: "confirm", source: "inferred" };
		remote.pending = [catalog];
		await start(true, remote.write_target);
		expect(JSON.parse(client.submitLocalToolOutput.mock.calls[0]![1].output)).toEqual({ tools: [] });
		await dispatch(call);
		expect(controller.getSnapshot().pending).toBeUndefined();
		expect(client.submitLocalToolOutput.mock.calls.at(-1)?.[1]).toMatchObject({
			call_id: call.call_id,
			is_error: true,
		});
		expect(run).not.toHaveBeenCalled();
	});

	it("自动判断路径不符则本轮停止写入，后续改回同名文件仍禁止派发", async () => {
		const { controller, remote, bind, start, dispatch, run, client } = fixture();
		bind.mockReturnValue(modern);
		remote.write_target = inferred;
		await start(true, inferred);
		await dispatch(another("wrong", "subdir/notes.txt"));
		await dispatch(call);
		expect(controller.getSnapshot().pending).toBeUndefined();
		expect(client.submitLocalToolOutput.mock.calls.map(([, output]) => output.is_error)).toEqual([true, true]);
		expect(run).not.toHaveBeenCalled();
	});

	it.each(["local", "confirm"] as const)("未预选路径时每次写入都要确认，同轮不能换文件 (%s)", async (location) => {
		const { controller, remote, dispatch, start, run, client } = fixture();
		remote.write_target = { location };
		await start(true, remote.write_target);
		await dispatch(call);
		expect(controller.getSnapshot().pending).toEqual(call);
		expect(run).not.toHaveBeenCalled();
		await controller.decide(true);
		expect(run).toHaveBeenCalledWith(
			expect.objectContaining({
				approved: true,
				turnEventId: "turn-a",
				writeTarget: { location },
				call,
			}),
		);
		const update = another("again");
		await dispatch(update);
		expect(controller.getSnapshot().pending).toEqual(update);
		await controller.decide(true);
		await dispatch(another("other", "other.txt"));
		expect(controller.getSnapshot().pending).toBeUndefined();
		expect(client.submitLocalToolOutput.mock.calls.at(-1)?.[1]).toMatchObject({ call_id: "other", is_error: true });
		expect(run).toHaveBeenCalledTimes(2);
	});

	it("全自动仅能写入已选文件，服务端回传目标缺失或不同均不得使用旧批准", async () => {
		const { remote, dispatch, start, run, controller, client } = fixture();
		const target = { location: "local", path: "notes.txt" } as const;
		remote.write_target = target;
		await start(true, target);
		await dispatch(call);
		// 宿主不再持有跨请求的自动执行权限。只为这笔已核对的精确路径请求出示批准。
		expect(run).toHaveBeenCalledWith(expect.objectContaining({ approved: true, writeTarget: target, call }));
		await dispatch(another("second", "other.txt"));
		expect(client.submitLocalToolOutput.mock.calls.at(-1)?.[1].is_error).toBe(true);
		expect(run).toHaveBeenCalledTimes(1);
		remote.write_target = undefined;
		await dispatch(another("third"));
		expect(controller.getSnapshot().errorCode).toBe("targetChanged");
		expect(run).toHaveBeenCalledTimes(1);
	});

	it.each(["missing", "changed", "unexpected"] as const)("清单也须与本页发送目标匹配 (%s)", async (scenario) => {
		const { controller, start, remote, client } = fixture();
		remote.pending = [catalog];
		remote.write_target = scenario === "missing" ? undefined : { location: "none" };
		await start(true, scenario === "unexpected" ? undefined : { location: "local" });
		expect(controller.getSnapshot().errorCode).toBe("targetChanged");
		expect(client.submitLocalToolOutput).not.toHaveBeenCalled();
	});

	it.each(["none", "cloud"] as const)("清单不返回基础工具，直接请求也不能绕过限制 (%s)", async (location) => {
		const { start, remote, client, run, bind, dispatch } = fixture();
		bind.mockReturnValue({ bindingId: "bound", tools: [write, read, shell], confirm: [write.name, shell.name] });
		remote.write_target = { location };
		remote.pending = [catalog];
		await start(true, remote.write_target);
		expect(JSON.parse(client.submitLocalToolOutput.mock.calls[0]![1].output)).toEqual({ tools: [] });
		await dispatch(call);
		await dispatch({ ...another("command"), name: shell.name, arguments: { command: "echo blocked" } });
		expect(client.submitLocalToolOutput.mock.calls.slice(1).map(([, value]) => value.is_error)).toEqual([true, true]);
		await dispatch({ ...another("read"), name: read.name, arguments: { path: "notes.txt" } });
		expect(run).toHaveBeenCalledTimes(1);
		expect(run).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: read.name }) }));
	});

	it.each(["deny", "cloud", "changed"] as const)(
		"审批期间拒绝、云端抢先写或参数变化都不能改写另一位置 (%s)",
		async (scenario) => {
			const { controller, start, remote, dispatch, run } = fixture();
			remote.write_target = { location: "confirm" };
			await start(true, remote.write_target);
			await dispatch(call);
			if (scenario === "cloud") remote.write_blocked = true;
			if (scenario === "changed") remote.pending = [another("changed", "changed.txt")];
			await controller.decide(scenario !== "deny");
			expect(controller.getSnapshot().pending).toBeUndefined();
			remote.write_blocked = undefined;
			await dispatch(another("other", "other.txt"));
			await controller.retry();
			expect(controller.getSnapshot().pending).toBeUndefined();
			expect(run).not.toHaveBeenCalled();
		},
	);

	it("回执不明时不重做写入，下一轮才能选择其他文件", async () => {
		const { controller, start, remote, client, run, dispatch } = fixture();
		remote.write_target = { location: "local", path: "notes.txt" };
		await start(true, remote.write_target);
		client.submitLocalToolOutput.mockRejectedValueOnce(new KitError("conflict", "回执丢失"));
		await dispatch(call);
		expect(controller.getSnapshot().errorCode).toBe("receipt");
		remote.write_blocked = true;
		await controller.retry();
		expect(client.submitLocalToolOutput.mock.calls.at(-1)?.[1]).toEqual(
			client.submitLocalToolOutput.mock.calls[0]?.[1],
		);
		await dispatch(another("late", "other.txt"));
		expect(run).toHaveBeenCalledTimes(1);
		remote.write_blocked = false;
		remote.write_target = undefined;
		remote.turn_event_id = "turn-b";
		remote.pending = [another("new", "other.txt")];
		const ack = await controller.beforeSend("one");
		ack(["turn-b"]);
		await vi.advanceTimersByTimeAsync(0);
		await controller.decide(true);
		expect(run).toHaveBeenCalledTimes(2);
		expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ turnEventId: "turn-b" }));
	});
});

describe("会话本机授权", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});
	it.each(["reconnect", "rebind", "lateCatalog"])(
		"授权变化时旧轮不能由新绑定认领，停止后可执行新请求 (%s)",
		async (scenario) => {
			const { controller, start, remote, client, run } = fixture();
			await start(true);
			if (scenario === "reconnect") {
				controller.disconnect();
				await controller.connect();
			}
			// 重绑时暂时没有待办。即使授权完全相同、全自动，晚到的清单和实际调用也要拦截。
			await controller.enable(["write"], true);
			await vi.advanceTimersByTimeAsync(0);
			remote.pending = scenario === "lateCatalog" ? [{ ...catalog, request_event_id: "late" }] : [call];
			controller.refresh(true);
			await vi.advanceTimersByTimeAsync(0);
			await controller.retry();
			expect(controller.getSnapshot()).toMatchObject({ errorCode: "targetChanged", automatic: false });
			expect(run).not.toHaveBeenCalled();
			expect(client.submitLocalToolOutput).not.toHaveBeenCalled();

			await controller.cancel(async () => {
				remote.pending = [];
			});
			const ack = await controller.beforeSend("one");
			remote.turn_event_id = "turn-b";
			const fresh = { ...catalog, request_event_id: "catalog-two", call_id: "catalog-next" };
			remote.pending = [fresh];
			ack(["turn-b"]);
			await vi.advanceTimersByTimeAsync(0);
			remote.pending = [{ ...call, request_event_id: "new-request", call_id: "new-call" }];
			remote.catalogs = [
				{
					request_event_id: "new-request",
					catalog_request_event_id: fresh.request_event_id,
					catalog_call_id: fresh.call_id,
					session_thread_id: fresh.session_thread_id,
				},
			];
			controller.refresh(true);
			await vi.advanceTimersByTimeAsync(0);
			await controller.decide(true);
			expect(run).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ bindingId: "auth-2", call: expect.objectContaining({ call_id: "new-call" }) }),
			);
			controller.dispose();
		},
	);
	it("先收到待办时等待发送回执，不认领其他页面的消息和缺失的回执", async () => {
		for (const ids of [[], ["other"], ["turn-a", "other"]]) {
			const { controller, remote, client } = fixture();
			await controller.connect();
			await controller.enable(["write"], true);
			const ack = await controller.beforeSend("one");
			remote.pending = [catalog];
			controller.refresh(true);
			await vi.advanceTimersByTimeAsync(0);
			expect(controller.getSnapshot().error).toBeUndefined();
			expect(client.submitLocalToolOutput).not.toHaveBeenCalled();
			ack(ids);
			await vi.advanceTimersByTimeAsync(0);
			expect(controller.getSnapshot().errorCode).toBe("targetChanged");
			expect(client.submitLocalToolOutput).not.toHaveBeenCalled();
			controller.dispose();
		}
	});
	it("首发时未连接，只认领本页已核实的清单请求", async () => {
		const { controller, remote, client } = fixture();
		const ack = await controller.beforeSend("one");
		controller.select("one");
		remote.pending = [catalog];
		ack(["turn-a"]);
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot()).toMatchObject({ awaitingConnection: true, waitingReason: "catalog" });
		await controller.connect();
		expect(controller.getSnapshot().waitingReason).toBe("catalog");
		await controller.enable(["write"], false);
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().waitingReason).toBeUndefined();
		expect(client.submitLocalToolOutput).toHaveBeenCalledTimes(1);
		expect(JSON.parse(client.submitLocalToolOutput.mock.calls[0]![1].output)).toEqual({ tools: [] });
		controller.dispose();
	});
	it("同批或其他线程的清单不能授权之前的调用", async () => {
		const { controller, remote, client, run, start, bind } = fixture();
		bind.mockReturnValue({ bindingId: "bound", tools: [extension], confirm: [] });
		remote.pending = [catalog];
		await start(true);
		client.submitLocalToolOutput.mockClear();
		remote.catalogs = [];
		remote.pending = [wrapped];
		controller.refresh(true);
		await vi.advanceTimersByTimeAsync(0);
		remote.catalogs = undefined;
		remote.pending = [{ ...wrapped, request_event_id: "different-thread", session_thread_id: "sthr_other" }];
		controller.refresh(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(run).not.toHaveBeenCalled();
		expect(client.submitLocalToolOutput.mock.calls.map(([, r]) => r.is_error)).toEqual([true, true]);
		controller.dispose();
	});

	it("回填响应丢失后暂时空待办不丢弃结果，只重交同一结果", async () => {
		const { controller, remote, client, run, start } = fixture();
		remote.pending = [call];
		await start();
		client.submitLocalToolOutput.mockRejectedValueOnce(new Error("offline"));
		await controller.decide(true);
		remote.pending = [];
		await expect(
			controller.cancel(async () => {
				throw new Error("timeout");
			}),
		).rejects.toThrow();
		await controller.retry();
		expect(controller.getSnapshot().errorCode).toBe("receipt");
		remote.pending = [{ ...call, call_id: "other", request_event_id: "other" }, call];
		await controller.retry();
		expect(run).toHaveBeenCalledTimes(1);
		expect(client.submitLocalToolOutput.mock.calls[1]?.[1]).toEqual(client.submitLocalToolOutput.mock.calls[0]?.[1]);
		controller.dispose();
	});
	it("清单回填冲突后，阶段切换和失败发送都不能触发重交，新轮独立获取清单", async () => {
		const { controller, remote, client, start } = fixture();
		remote.pending = [catalog];
		client.submitLocalToolOutput.mockRejectedValueOnce(new KitError("conflict", "待办发生变化"));
		await start();
		controller.refresh(false);
		await vi.advanceTimersByTimeAsync(0);
		controller.refresh(true);
		await vi.advanceTimersByTimeAsync(10000);
		const failed = await controller.beforeSend("one");
		failed([]);
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().errorCode).toBe("receipt");
		expect(client.submitLocalToolOutput).toHaveBeenCalledTimes(1);
		const ack = await controller.beforeSend("one");
		remote.turn_event_id = "turn-b";
		remote.pending = [{ ...catalog, request_event_id: "catalog-two", call_id: "catalog-next" }];
		ack(["turn-b"]);
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().error).toBeUndefined();
		expect(client.submitLocalToolOutput.mock.calls.map(([, value]) => value.call_id)).toEqual([
			"catalog",
			"catalog-next",
		]);
		controller.dispose();
	});
	it("旧清单回填的迟到错误不覆盖新轮", async () => {
		const { controller, remote, client, start } = fixture();
		remote.pending = [catalog];
		let fail!: (error: Error) => void;
		client.submitLocalToolOutput.mockReturnValueOnce(
			new Promise((_, reject) => {
				fail = reject;
			}),
		);
		await start();
		const ack = await controller.beforeSend("one");
		remote.turn_event_id = "turn-b";
		remote.pending = [{ ...catalog, request_event_id: "catalog-two", call_id: "catalog-next" }];
		ack(["turn-b"]);
		fail(new Error("offline"));
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().error).toBeUndefined();
		expect(client.submitLocalToolOutput.mock.calls[1]?.[1].call_id).toBe("catalog-next");
		controller.dispose();
	});
	it("无需审批的本机读取回填失败后不能自动重读，人工核对时拒绝变更参数", async () => {
		const { controller, remote, client, run, start, bind } = fixture();
		const read = tool("kit_local_read");
		bind.mockReturnValue({ bindingId: "auth-read", tools: [read], confirm: [] });
		await start();
		const original = { ...call, name: read.name, arguments: { path: "notes.txt" } };
		remote.pending = [original];
		client.submitLocalToolOutput.mockRejectedValueOnce(new Error("offline"));
		controller.refresh(true);
		await vi.advanceTimersByTimeAsync(0);
		controller.refresh(false);
		await vi.advanceTimersByTimeAsync(0);
		controller.refresh(true);
		await vi.advanceTimersByTimeAsync(10000);
		remote.pending = [{ ...original, arguments: { path: "another.txt" } }];
		await controller.retry();
		expect(controller.getSnapshot().errorCode).toBe("receipt");
		expect(run).toHaveBeenCalledTimes(1);
		expect(client.submitLocalToolOutput).toHaveBeenCalledTimes(1);
		controller.dispose();
	});
	it.each(["interrupt", "rebind"])("回填未确认时中断或换绑不重放旧结果（%s）", async (scenario) => {
		const { controller, remote, client, run, start } = fixture();
		remote.pending = [call];
		await start();
		client.submitLocalToolOutput.mockRejectedValueOnce(new Error("offline"));
		await controller.decide(true);
		if (scenario === "interrupt") controller.refresh(false, true);
		else await controller.enable(["write"], true);
		await vi.advanceTimersByTimeAsync(0);
		controller.refresh(true);
		await vi.advanceTimersByTimeAsync(0);
		await controller.retry();
		expect(controller.getSnapshot().errorCode).toBe(scenario === "interrupt" ? undefined : "targetChanged");
		expect(controller.getSnapshot().pending).toBeUndefined();
		expect(run).toHaveBeenCalledTimes(1);
		expect(client.submitLocalToolOutput).toHaveBeenCalledTimes(1);
		controller.dispose();
	});
	it("首条消息前在本机完成授权，全自动和已执行标记都只属于当前会话", async () => {
		const { controller, start, remote, bind, run } = fixture();
		remote.pending = [call];
		await start(true);
		expect(bind).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(7000);
		expect(run).toHaveBeenCalledTimes(1);
		remote.pending = [{ ...call, request_event_id: "event-two" }];
		controller.refresh();
		await vi.advanceTimersByTimeAsync(0);
		expect(run).toHaveBeenCalledTimes(2);
		controller.select("two");
		await vi.advanceTimersByTimeAsync(7000);
		expect(controller.getSnapshot()).toMatchObject({ automatic: false, connected: false, enabled: false });
		expect(run).toHaveBeenCalledTimes(2);
		controller.dispose();
	});
	it("确认期间请求参数改变时不能复用原决定，重新核对后可拒绝", async () => {
		const { controller, start, remote, client, run } = fixture();
		remote.pending = [call];
		await start();
		expect(controller.getSnapshot().pending).toEqual(call);
		remote.pending = [{ ...call, arguments: { path: "changed" } }];
		await controller.decide(true);
		expect(controller.getSnapshot()).toMatchObject({ errorCode: "stale", error: expect.stringContaining("失效") });
		expect(client.submitLocalToolOutput).not.toHaveBeenCalled();
		await controller.retry();
		await controller.decide(false);
		expect(client.submitLocalToolOutput.mock.calls[0]?.[1]).toMatchObject({
			call_id: "call-one",
			session_thread_id: "thread-a",
			is_error: true,
		});
		expect(run).not.toHaveBeenCalled();
		controller.dispose();
	});
	it("回填响应丢失只允许手动重交相同结果，绝不再次运行工具", async () => {
		const { controller, start, remote, client, run } = fixture();
		remote.pending = [call];
		await start();
		client.submitLocalToolOutput.mockRejectedValueOnce(new Error("offline"));
		await controller.decide(true);
		// 同轮其他 Function 的输出可能先触发 running，再回到 requires_action。
		controller.refresh(false);
		await vi.advanceTimersByTimeAsync(0);
		controller.refresh(true);
		await vi.advanceTimersByTimeAsync(15000);
		expect(client.submitLocalToolOutput).toHaveBeenCalledTimes(1);
		expect(controller.getSnapshot().errorCode).toBe("receipt");
		expect(controller.getSnapshot().pending).toBeUndefined();
		const reviewing = controller.retry();
		controller.refresh(false);
		await reviewing;
		expect(controller.getSnapshot().errorCode).toBe("receipt");
		expect(client.submitLocalToolOutput).toHaveBeenCalledTimes(1);
		await controller.retry();
		expect(controller.getSnapshot().errorCode).toBeUndefined();
		expect(run).toHaveBeenCalledTimes(1);
		const calls = client.submitLocalToolOutput.mock.calls;
		expect(calls[1]?.[1]).toEqual(calls[0]?.[1]);
		expect(calls[1]?.[1]).toMatchObject({ request_event_id: "event-one", call_id: "call-one", output: "done" });
		controller.dispose();
	});
	it("预置清单只包含勾选项，未授权目标返回错误，转发已授权请求时保留原身份", async () => {
		const { controller, start, remote, client, run, bind } = fixture();
		bind.mockReturnValue({ bindingId: "auth-1", tools: [write, extension], confirm: [extension.name] });
		const output = client.submitLocalToolOutput;
		remote.pending = [catalog];
		await start();
		expect(JSON.parse(output.mock.calls[0]![1].output)).toEqual({ tools: [extension] });
		const dispatch = {
			...call,
			request_event_id: "call-dispatch",
			name: "kit_local_call",
			arguments: { name: "kit_local_shell", arguments: {} },
		};
		remote.pending = [dispatch];
		// 下一次调用的 SSE 即使在清单回填时已到达，也不应再等一次空闲轮询。
		await vi.advanceTimersByTimeAsync(500);
		expect(output.mock.calls[1]?.[1].is_error).toBe(true);
		expect(run).not.toHaveBeenCalled();
		remote.pending = [
			{ ...dispatch, request_event_id: "event-two", arguments: { name: extension.name, arguments: call.arguments } },
		];
		controller.refresh();
		await vi.advanceTimersByTimeAsync(0);
		await controller.decide(true);
		expect(run).toHaveBeenCalledWith({
			op: "execute",
			bindingId: "auth-1",
			sessionId: "one",
			approved: true,
			call: { ...call, name: extension.name, request_event_id: "event-two" },
		});
		controller.disconnect();
		expect(controller.getSnapshot().enabled).toBe(false);
	});
	it("缺少完整声明时启用失败，首条本机请求不会静默发送，随后可以普通聊天", async () => {
		const { controller, bind, remote, run, client } = fixture("unsupported");
		remote.pending = [call];
		await controller.connect();
		await controller.enable(["write"], true);
		await expect(controller.beforeSend("one")).rejects.toThrow();
		expect(controller.getSnapshot()).toMatchObject({
			enabled: false,
			automatic: false,
			awaitingConnection: false,
			errorCode: "unsupported",
		});
		await controller.beforeSend("one");
		expect(bind).not.toHaveBeenCalled();
		expect(run).not.toHaveBeenCalled();
		expect(client.submitLocalToolOutput).not.toHaveBeenCalled();
		controller.dispose();
	});
	it("非固定入口的直接调用即使同名且已勾选也不派发，入口缺失后撤回授权", async () => {
		const { controller, start, remote, run, client, bind } = fixture();
		bind.mockReturnValue({ bindingId: "auth-1", tools: [extension], confirm: [] });
		remote.pending = [{ ...call, name: extension.name }];
		await start(true);
		expect(run).not.toHaveBeenCalled();
		expect(client.submitLocalToolOutput).not.toHaveBeenCalled();
		remote.mode = "unsupported";
		remote.pending = [call];
		controller.refresh();
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot()).toMatchObject({
			enabled: false,
			connected: false,
			automatic: false,
			errorCode: "unsupported",
		});
		expect(run).not.toHaveBeenCalled();
		controller.dispose();
	});
	it("未连接的预置会话补查并发现待办，停止后可直接发下一条普通消息", async () => {
		const { controller, remote, client, run } = fixture();
		controller.select("one");
		controller.refresh(true);
		remote.pending = [{ ...call, name: "kit_local_catalog", arguments: {} }];
		await vi.advanceTimersByTimeAsync(6000);
		expect(client.localTools).toHaveBeenCalledTimes(2);
		expect(controller.getSnapshot()).toMatchObject({
			awaitingConnection: true,
			waitingReason: "unbound",
			enabled: false,
		});
		await controller.cancel(async () => {});
		controller.refresh(true);
		await vi.advanceTimersByTimeAsync(5000);
		expect(controller.getSnapshot().awaitingConnection).toBe(false);
		expect(controller.getSnapshot().waitingReason).toBeUndefined();
		await controller.beforeSend("one");
		expect(run).not.toHaveBeenCalled();
		controller.dispose();
	});
	it("历史晚到时重连重新核验，其他页面结束本轮后解除等待且不执行", async () => {
		const { controller, remote, client, run } = fixture();
		controller.select("one");
		controller.refresh(true);
		await vi.advanceTimersByTimeAsync(5000);
		await controller.connect();
		await vi.advanceTimersByTimeAsync(5000);
		remote.pending = [call];
		await vi.advanceTimersByTimeAsync(10000);
		expect(controller.getSnapshot()).toMatchObject({ awaitingConnection: true, enabled: false });
		remote.pending = [];
		controller.refresh(false);
		expect(controller.getSnapshot().awaitingConnection).toBe(false);
		await controller.beforeSend("one");
		const count = client.localTools.mock.calls.length;
		await vi.advanceTimersByTimeAsync(30000);
		expect(client.localTools).toHaveBeenCalledTimes(count);
		expect(run).not.toHaveBeenCalled();
		controller.dispose();
	});
	it("离开待处理阶段时丢弃仍在途的旧待办查询", async () => {
		const { controller, remote } = fixture();
		controller.select("one");
		await vi.advanceTimersByTimeAsync(0);
		remote.pending = [call];
		controller.refresh(true);
		controller.refresh(false);
		await vi.advanceTimersByTimeAsync(5000);
		expect(controller.getSnapshot().awaitingConnection).toBe(false);
		controller.dispose();
	});
	it("其他页面结束本轮时移除审批卡，下一轮仍可收到新的独立审批", async () => {
		const { controller, start, remote, client, run } = fixture();
		remote.pending = [call];
		await start();
		controller.refresh(true);
		expect(controller.getSnapshot().pending).toEqual(call);

		// SSE 先到时，待办接口仍可能短暂返回旧快照。
		controller.refresh(false);
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().pending).toBeUndefined();
		await controller.decide(true);
		const ack = await controller.beforeSend("one");
		remote.turn_event_id = "turn-b";
		const next = { ...call, request_event_id: "event-two", call_id: "call-two" };
		remote.pending = [next];
		ack(["turn-b"]);
		controller.refresh(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().pending).toEqual(next);
		expect(run).not.toHaveBeenCalled();
		expect(client.submitLocalToolOutput).not.toHaveBeenCalled();
		controller.dispose();
	});
	it("支持定向取消的绑定传原调用身份，普通停止只中断本轮，迟到结果不重交", async () => {
		const { controller, start, remote, client, run, bind, cancel } = fixture();
		const summary = { bindingId: "bound", scopedCancellation: true, tools: [write], confirm: [] };
		bind.mockReturnValue(summary);
		let finish!: () => void;
		run.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = () => resolve({ output: "old", is_error: false });
			}),
		);
		remote.pending = [call];
		await start(true);
		const owner = { bindingId: "bound", sessionId: "one", turnEventId: "turn-a" };
		expect(run).toHaveBeenCalledWith(expect.objectContaining(owner));
		controller.refresh(true, [call.request_event_id]);
		await vi.advanceTimersByTimeAsync(0);
		const { request_event_id, call_id, session_thread_id } = call;
		expect(cancel).toHaveBeenCalledExactlyOnceWith({
			op: "cancel",
			target: { ...owner, call: { request_event_id, call_id, session_thread_id } },
		});
		finish();
		await vi.advanceTimersByTimeAsync(0);
		expect(client.submitLocalToolOutput).not.toHaveBeenCalled();
		controller.finishTurn();
		remote.pending = [];
		remote.turn_event_id = "turn-b";
		const ack = await controller.beforeSend("one");
		ack(["turn-b"]);
		await controller.cancel();
		expect(cancel).toHaveBeenLastCalledWith({ op: "cancel", target: { ...owner, turnEventId: "turn-b" } });
		controller.dispose();
	});
	it("旧宿主没有执行本地操作时不发送无目标取消", async () => {
		const { controller, start, remote, client, cancel } = fixture();
		remote.pending = [catalog];
		let reply!: () => void;
		client.submitLocalToolOutput.mockReturnValueOnce(
			new Promise((resolve) => {
				reply = () => resolve({ event_ids: ["late"] });
			}),
		);
		await start();
		expect(client.submitLocalToolOutput).toHaveBeenCalledOnce();
		controller.refresh(false, [catalog.request_event_id]);
		await vi.advanceTimersByTimeAsync(0);
		reply();
		await controller.cancel();
		expect(cancel).not.toHaveBeenCalled();
		controller.dispose();
	});
	it.each([false, true])("跨页中断时取消旧调用并接受下一轮（回放已跨轮：%s）", async (replayed) => {
		const { controller, start, remote, client, run, cancel } = fixture();
		let finish!: () => void;
		run.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = () => resolve({ output: "old", is_error: false });
			}),
		);
		remote.pending = [call];
		await start(true);
		expect(controller.getSnapshot().running).toBe(write.name);

		if (replayed) controller.refresh(true, [call.request_event_id]);
		else controller.refresh(false, true);
		await vi.advanceTimersByTimeAsync(0);
		expect(cancel).toHaveBeenCalledTimes(1);
		// 宿主返回晚到结果时，旧请求仍可能出现在分页待办里。
		finish();
		await vi.advanceTimersByTimeAsync(10000);
		expect(run).toHaveBeenCalledTimes(1);
		expect(client.submitLocalToolOutput).not.toHaveBeenCalled();
		expect(controller.getSnapshot()).toMatchObject({ connected: true, enabled: true, busy: false, error: undefined });

		const next = { ...call, request_event_id: "event-two", call_id: "call-two" };
		remote.pending = [next];
		const ack = await controller.beforeSend("one");
		remote.turn_event_id = "turn-b";
		ack(["turn-b"]);
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot()).toMatchObject({ permission: "ask", automatic: false, pending: next });
		expect(run).toHaveBeenCalledTimes(1);
		await controller.decide(true, next);
		expect(run).toHaveBeenCalledTimes(2);
		expect(client.submitLocalToolOutput).toHaveBeenCalledExactlyOnceWith(
			"one",
			expect.objectContaining({ call_id: next.call_id, output: "done" }),
			expect.any(AbortSignal),
		);
		controller.dispose();
	});
	it("结束本轮期间迟到的审批查询不能恢复旧卡", async () => {
		const { controller, start, remote, client, run } = fixture();
		await start();
		let reply: (value: LocalToolState) => void = () => {};
		client.localTools.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					reply = resolve;
				}),
		);
		controller.refresh(true);
		controller.refresh(false);
		reply({ mode: "preset", pending: [call] });
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().pending).toBeUndefined();
		remote.pending = [];
		expect(run).not.toHaveBeenCalled();
		controller.dispose();
	});
	it("停止失败时保留经核对的审批卡，重复点击仅中断一次，用户仍可拒绝", async () => {
		const { controller, start, remote, client, run } = fixture();
		remote.pending = [call];
		await start();
		const interrupt = vi.fn().mockRejectedValue(new Error("offline"));
		const stop = controller.cancel(interrupt);
		expect(controller.getSnapshot()).toMatchObject({ busy: true, pending: call });
		await controller.cancel(interrupt);
		await expect(stop).rejects.toThrow();
		expect(interrupt).toHaveBeenCalledTimes(1);
		expect(controller.getSnapshot()).toMatchObject({ busy: false, pending: call });
		await controller.decide(false);
		expect(run).not.toHaveBeenCalled();
		expect(client.submitLocalToolOutput).toHaveBeenCalledExactlyOnceWith(
			"one",
			expect.objectContaining({ call_id: call.call_id, is_error: true }),
			expect.any(AbortSignal),
		);
		controller.dispose();
	});
	it("中断响应丢失且远端已结束时清除过期审批", async () => {
		const { controller, start, remote, run } = fixture();
		remote.pending = [call];
		await start();
		await expect(
			controller.cancel(async () => {
				remote.pending = [];
				throw new Error("timeout");
			}),
		).rejects.toThrow();
		expect(controller.getSnapshot().pending).toBeUndefined();
		await controller.decide(true);
		expect(run).not.toHaveBeenCalled();
		controller.dispose();
	});
	it("停止进行中切换会话，旧中断失败不能覆盖新会话", async () => {
		const { controller, start, remote, client } = fixture();
		remote.pending = [call];
		await start();
		let fail!: (reason: Error) => void;
		const stop = controller.cancel(
			() =>
				new Promise<void>((_, reject) => {
					fail = reject;
				}),
		);
		remote.pending = [];
		controller.select("two");
		await vi.advanceTimersByTimeAsync(0);
		const checks = client.localTools.mock.calls.length;
		fail(new Error("offline"));
		await stop;
		expect(client.localTools).toHaveBeenCalledTimes(checks);
		expect(controller.getSnapshot()).toMatchObject({ awaitingConnection: false, connected: false, busy: false });
		await controller.beforeSend("two");
		controller.dispose();
	});
	it("全自动执行期间停止失败时结果未知，不能重新执行或回填", async () => {
		const { controller, start, remote, client, run } = fixture();
		let finish!: () => void;
		run.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = () => resolve({ output: "done", is_error: false });
			}),
		);
		remote.pending = [call];
		await start(true);
		await expect(
			controller.cancel(async () => {
				throw new Error("offline");
			}),
		).rejects.toThrow();
		finish();
		expect(controller.getSnapshot()).toMatchObject({ connected: false, automatic: false, errorCode: "execution" });
		await controller.retry();
		await vi.advanceTimersByTimeAsync(10000);
		expect(run).toHaveBeenCalledTimes(1);
		expect(client.submitLocalToolOutput).not.toHaveBeenCalled();
		controller.dispose();
	});
	it("取消后即使再次收到旧待办，迟到的执行结果也不会提交或重跑", async () => {
		const { controller, start, remote, client, run } = fixture();
		let finish!: () => void;
		run.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = () => resolve({ output: "ok", is_error: false });
			}),
		);
		remote.pending = [call];
		await start(true);
		expect(controller.getSnapshot().running).toBe(write.name);
		expect(controller.getSnapshot().executingRequestId).toBe(call.request_event_id);
		await controller.cancel();
		expect(controller.getSnapshot().executingRequestId).toBeUndefined();
		finish();
		controller.refresh();
		await vi.advanceTimersByTimeAsync(10000);
		expect(run).toHaveBeenCalledTimes(1);
		expect(client.submitLocalToolOutput).not.toHaveBeenCalled();
		controller.dispose();
	});
});
