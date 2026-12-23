import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalToolCall, LocalToolDefinition, LocalToolOutput, LocalToolState } from "../protocol/index.ts";
import { createLocalToolsController } from "./local-tools.ts";

const write: LocalToolDefinition = {
	type: "function",
	name: "kit_local_write",
	description: "写入",
	parameters: { type: "object" },
};
const call: LocalToolCall = {
	request_event_id: "event-one",
	call_id: "call-one",
	session_thread_id: "thread-a",
	name: write.name,
	arguments: { path: "notes.txt", content: "test" },
};

function request(target: LocalToolCall = call): LocalToolCall {
	return { ...target, name: "kit_local_call", arguments: { name: target.name, arguments: target.arguments } };
}

function fixture(mode: LocalToolState["mode"] = "preset") {
	const remote: LocalToolState = { pending: [], mode };
	const bind = vi.fn(() => ({ tools: [write], confirm: [write.name] }));
	const client = {
		supports: () => true,
		localTools: vi.fn(async () => structuredClone(remote)),
		submitLocalToolOutput: vi.fn(async (_id: string, _output: LocalToolOutput) => ({ event_ids: ["output"] })),
	};
	const run = vi.fn(async (_req: unknown) => ({ output: "done", is_error: false }));
	const cancel = vi.fn(async () => null);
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
					return cancel();
				default:
					return null;
			}
		},
	};
	const controller = createLocalToolsController(client, host);
	async function start(automatic = false) {
		await controller.connect();
		await controller.enable(["write"], automatic);
		await controller.beforeSend("one");
		controller.select("one");
		await vi.advanceTimersByTimeAsync(0);
	}
	return { controller, start, remote, client, run, bind, cancel };
}

describe("会话本机授权", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});
	it("首条消息前在本机完成授权，全自动和已执行标记都只属于当前会话", async () => {
		const { controller, start, remote, bind, run } = fixture();
		remote.pending = [request()];
		await start(true);
		expect(bind).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(7000);
		expect(run).toHaveBeenCalledTimes(1);
		remote.pending = [request({ ...call, request_event_id: "event-two" })];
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
		remote.pending = [request()];
		await start();
		expect(controller.getSnapshot().pending).toEqual(call);
		remote.pending = [request({ ...call, arguments: { path: "changed" } })];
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
		remote.pending = [request()];
		client.submitLocalToolOutput.mockRejectedValueOnce(new Error("offline"));
		await start();
		await controller.decide(true);
		controller.refresh();
		await vi.advanceTimersByTimeAsync(15000);
		expect(client.submitLocalToolOutput).toHaveBeenCalledTimes(1);
		expect(controller.getSnapshot().errorCode).toBe("receipt");
		await controller.retry();
		expect(controller.getSnapshot().errorCode).toBeUndefined();
		expect(run).toHaveBeenCalledTimes(1);
		const calls = client.submitLocalToolOutput.mock.calls;
		expect(calls[1]?.[1]).toEqual(calls[0]?.[1]);
		expect(calls[1]?.[1]).toMatchObject({ request_event_id: "event-one", call_id: "call-one", output: "done" });
		controller.dispose();
	});
	it("预置清单只包含勾选项，未授权目标返回错误，转发已授权请求时保留原身份", async () => {
		const { controller, start, remote, client, run } = fixture();
		const output = client.submitLocalToolOutput;
		remote.pending = [{ ...call, name: "kit_local_catalog", arguments: {} }];
		await start();
		expect(JSON.parse(output.mock.calls[0]![1].output)).toEqual({ tools: [write] });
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
			{ ...dispatch, request_event_id: "event-two", arguments: { name: write.name, arguments: call.arguments } },
		];
		controller.refresh();
		await vi.advanceTimersByTimeAsync(0);
		await controller.decide(true);
		expect(run).toHaveBeenCalledWith({
			op: "execute",
			sessionId: "one",
			approved: true,
			call: { ...call, request_event_id: "event-two" },
		});
		controller.disconnect();
		expect(controller.getSnapshot().enabled).toBe(false);
	});
	it("没有两个入口时启用失败，首条本机请求不会静默发送，随后可以普通聊天", async () => {
		const { controller, bind, remote, run, client } = fixture("unsupported");
		remote.pending = [request()];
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
		const { controller, start, remote, run, client } = fixture();
		remote.pending = [call];
		await start(true);
		expect(run).not.toHaveBeenCalled();
		expect(client.submitLocalToolOutput).not.toHaveBeenCalled();
		remote.mode = "unsupported";
		remote.pending = [request()];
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
		expect(controller.getSnapshot()).toMatchObject({ awaitingConnection: true, enabled: false });
		await controller.cancel(async () => {});
		controller.refresh(true);
		await vi.advanceTimersByTimeAsync(5000);
		expect(controller.getSnapshot().awaitingConnection).toBe(false);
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
		remote.pending = [request()];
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
		remote.pending = [request()];
		controller.refresh(true);
		controller.refresh(false);
		await vi.advanceTimersByTimeAsync(5000);
		expect(controller.getSnapshot().awaitingConnection).toBe(false);
		controller.dispose();
	});
	it("其他页面结束本轮时移除审批卡，下一轮仍可收到新的独立审批", async () => {
		const { controller, start, remote, client, run } = fixture();
		remote.pending = [request()];
		await start();
		controller.refresh(true);
		expect(controller.getSnapshot().pending).toEqual(call);

		// SSE 先到时，待办接口仍可能短暂返回旧快照。
		controller.refresh(false);
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().pending).toBeUndefined();
		await controller.decide(true);
		await controller.beforeSend("one");
		const next = { ...call, request_event_id: "event-two", call_id: "call-two" };
		remote.pending = [request(next)];
		controller.refresh(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().pending).toEqual(next);
		expect(run).not.toHaveBeenCalled();
		expect(client.submitLocalToolOutput).not.toHaveBeenCalled();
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
		remote.pending = [request()];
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
		remote.pending = [request(next)];
		controller.refresh(true);
		await vi.advanceTimersByTimeAsync(0);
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
		reply({ mode: "preset", pending: [request()] });
		await vi.advanceTimersByTimeAsync(0);
		expect(controller.getSnapshot().pending).toBeUndefined();
		remote.pending = [];
		expect(run).not.toHaveBeenCalled();
		controller.dispose();
	});
	it("停止失败时保留经核对的审批卡，重复点击仅中断一次，用户仍可拒绝", async () => {
		const { controller, start, remote, client, run } = fixture();
		remote.pending = [request()];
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
		remote.pending = [request()];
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
		remote.pending = [request()];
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
		remote.pending = [request()];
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
		remote.pending = [request()];
		await start(true);
		expect(controller.getSnapshot().running).toBe(write.name);
		await controller.cancel();
		finish();
		controller.refresh();
		await vi.advanceTimersByTimeAsync(10000);
		expect(run).toHaveBeenCalledTimes(1);
		expect(client.submitLocalToolOutput).not.toHaveBeenCalled();
		controller.dispose();
	});
});
