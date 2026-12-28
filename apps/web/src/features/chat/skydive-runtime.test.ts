import type { UseChatResult } from "@openagentkit/sdk/chat/hooks";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { expect, it, vi } from "vitest";
import type { LocalWorkspace } from "../../lib/local-tools";
import { createDelegation, createVisionRequests, createVoiceContext } from "./skydive-runtime";

it("语音控制按桌面和云端分别判断，普通进度不切换任务，未知或已过期的代次不执行", () => {
	const state = { id: "a", control: 1, source: "报表", phase: "running", automatic: false, summary: "" };
	const chat = {
		phase: "running",
		providerTurn: { status: "active", startEventId: "m1", inputEventId: "a" },
	} as UseChatResult;
	const scope = createVoiceContext(() => ({ state, props: { chat } }));
	const old = scope.capture();
	state.phase = "checking";
	expect(scope.capture()).toBe(old);
	chat.providerTurn = { status: "active", startEventId: "m2", inputEventId: "b" };
	expect(scope.matches("steer", old)).toBe(false);
	expect(scope.matches("pause", old)).toBe(true);
	const current = scope.capture();
	state.control++;
	expect(scope.matches("pause", current)).toBe(false);
	expect(scope.matches("steer", current)).toBe(true);
	expect(scope.matches("adjust")).toBe(false);
	expect(scope.matches("delegate")).toBe(false);
});

it("云端换轮复用相同 running ID 时，旧的引导和委派不能作用于下一轮", () => {
	const state = { control: 1, id: "task", source: "窗口", phase: "paused", automatic: false, summary: "" };
	const chat = {
		phase: "running",
		providerTurn: { status: "active", startEventId: "r", previousEndEventId: null, inputEventId: "a" },
	} as UseChatResult;
	const scope = createVoiceContext(() => ({ state, props: { chat } }));
	const first = scope.capture();
	chat.providerTurn = { status: "active", startEventId: "r", previousEndEventId: "end-a", inputEventId: "b" };
	expect(scope.matches("steer", first)).toBe(false);
	expect(scope.matches("delegate", first)).toBe(false);
	expect(scope.matches("resume", first)).toBe(true);
	expect(scope.matches("steer", scope.capture())).toBe(true);
});

it.each([null, "end"])("起始和终态（%s）同时复用时只让新输入的语音指令通过", (previousEndEventId) => {
	const state = { control: 1, id: "task", source: "窗口", phase: "paused", automatic: false, summary: "" };
	const identity = { status: "active" as const, startEventId: "r", previousEndEventId };
	const chat = { phase: "running", providerTurn: { ...identity, inputEventId: "a" } } as UseChatResult;
	const scope = createVoiceContext(() => ({ state, props: { chat } }));
	const before = scope.capture();
	chat.providerTurn = { ...identity, inputEventId: "b" };
	expect(scope.matches("steer", before)).toBe(false);
	expect(scope.matches("delegate", before)).toBe(false);
	expect(scope.matches("resume", before)).toBe(true);
	expect(scope.matches("steer", scope.capture())).toBe(true);
	chat.providerTurn = identity;
	const unknown = scope.capture();
	expect(scope.matches("steer", unknown)).toBe(false);
	expect(scope.matches("delegate", unknown)).toBe(false);
	expect(scope.matches("resume", unknown)).toBe(true);
});

it("接管对两条在途推理逐项发出取消，旧响应不得回填到恢复的任务", async () => {
	const signals: AbortSignal[] = [];
	const replies: Array<() => void> = [];
	const client = {
		skydive: vi.fn((_id, _input, signal) => {
			signals.push(signal);
			return new Promise((resolve) => replies.push(() => resolve({ choice: { result: signals.length } })));
		}),
	} as unknown as KitClient;
	const request = vi.fn(async () => {});
	const vision = createVisionRequests(client, "s", request);
	const infer = (id: string) =>
		vision.infer({
			session: "s",
			id,
			kind: "infer",
			payload: { messages: [{ role: "user", content: "选择下一项" }], enable_thinking: false },
		});
	const old = [infer("a"), infer("b")];
	vision.cancel("a");
	vision.cancel("b");
	const resumed = infer("c");
	expect(signals.map((s) => s.aborted)).toEqual([true, true, false]);
	for (const reply of replies) reply();
	await Promise.all([...old, resumed]);
	expect(request).toHaveBeenCalledExactlyOnceWith({ op: "answer", id: "c", value: { result: 3 } });
});

it("结束协作取消未返回的委派连接，不启用迟到的目录，不误断其他工作区", async () => {
	let finish!: () => void;
	const state = { connected: false, tools: [] as { id: string }[] };
	const enable = vi.fn();
	const local = {
		controller: { enable, getSnapshot: () => state },
		connect: () =>
			new Promise((resolve) => {
				finish = () => resolve(true);
			}),
		disconnect: vi.fn(),
	};
	const binding = createDelegation(local as unknown as LocalWorkspace);
	const pending = binding.toggle();
	binding.disconnect();
	state.tools = [{ id: "skydive_task" }];
	finish();
	await pending;
	expect(enable).not.toHaveBeenCalled();
	state.connected = true;
	state.tools = [{ id: "files" }];
	binding.disconnect();
	expect(local.disconnect).toHaveBeenCalledTimes(1);
});
