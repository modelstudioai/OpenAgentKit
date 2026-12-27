import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { expect, it, vi } from "vitest";
import type { LocalWorkspace } from "../../lib/local-tools";
import { createDelegation, createVisionRequests } from "./skydive-runtime";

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
