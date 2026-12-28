import { describe, expect, it } from "vitest";
import type { SessionEvent } from "./events.ts";
import { localAgentToolResult, pendingLocalAgentRequest } from "./local-agent.ts";

const turn = { round: "r1", turnEventId: "u1", targets: [{ target: "a", writable: false }] };
const user: SessionEvent = { type: "message", role: "user", event_id: "u1", metadata: { thread_id: "thrd_1" } };
const args = { round: "r1", target: "a", objective: "检查目录", path: "example" };
function call(input: unknown = args): SessionEvent {
	return {
		type: "function_call",
		role: "assistant",
		event_id: "req",
		metadata: { thread_id: "thrd_1" },
		content: [{ type: "data", data: { name: "run_local_agent", call_id: "c1", arguments: input } }],
	};
}
const pending = (events: SessionEvent[]) => pendingLocalAgentRequest(turn, events, ["c1"]);

describe("独立 Agent 的设备委派", () => {
	it("历史终态、动作 ID 或会话状态与详情冲突时，不签发开工许可", () => {
		const state = (status: string, type: string, ids?: string[]): SessionEvent => ({
			type: "session_status",
			content: [
				{ type: "data", data: { session_status: status, stop_reason: { type, pending_function_call_ids: ids } } },
			],
		});
		const waiting = state("idle", "requires_action", ["c1"]);
		expect(pending([user, call(), waiting])).toBeDefined();
		for (const stale of [
			state("idle", "end_turn"),
			state("failed", "error"),
			state("running", ""),
			state("idle", "requires_action", ["other"]),
			state("idle", "requires_action", []),
		]) {
			expect(pending([user, call(), waiting, stale])).toBeUndefined();
		}
	});
	it("严格按原轮次和唯一待办回填，未知结果不能报告完成", () => {
		const request = pending([user, call(JSON.stringify(args))]);
		expect(request).toMatchObject({ requestEventId: "req", callId: "c1", threadId: "thrd_1", task: args });
		if (!request) throw Error("未解析出待办");
		const output = localAgentToolResult(request, { status: "unknown", text: "设备失联" });
		expect(output).toMatchObject({
			session_thread_id: "thrd_1",
			is_error: true,
			content: [{ data: { call_id: "c1" } }],
		});
		expect(JSON.parse(output.content[0]!.data.output)).toMatchObject({
			round: "r1",
			call: "c1",
			result: { status: "unknown" },
		});
		expect(pending([user, call(), { ...output, event_id: "result" }])).toBeUndefined();
	});
	it("中断、失败、子线程或重复回执均不能触发新作业", () => {
		expect(pending([user, call(), { type: "interrupt" }])).toBeUndefined();
		expect(pending([user, { ...call(), is_error: true }])).toBeUndefined();
		expect(pending([user, user, call()])).toBeUndefined();
		expect(pending([user, call(), { type: "message", event_id: "req" }])).toBeUndefined();
		const metadata = { thread_id: "sthr_child" };
		expect(
			pending([
				{ ...user, metadata },
				{ ...call(), metadata },
			]),
		).toBeUndefined();
		const repeated = call().content ?? [];
		expect(pending([user, { ...call(), content: [...repeated, ...repeated] }])).toBeUndefined();
	});
	it("拒绝旧轮、重复调用、歧义线程和未获授权的写入提议", () => {
		for (const event of [
			call({ ...args, round: "previous" }),
			call({ ...args, target: "b" }),
			call({ ...args, write: true }),
			call({ ...args, device: "other" }),
			call("not JSON"),
			{ ...call(), metadata: { thread_id: "thrd_2" } },
			{ ...call(), metadata: { thread_id: "thrd_1", call_id: "different-call" } },
			{ ...call(), metadata: { thread_id: "thrd_1", session_thread_id: "thrd_2" } },
			{ ...call(), metadata: { thread_id: "thrd_1", event_status: "in_progress" } },
		]) {
			expect(pending([user, event])).toBeUndefined();
		}
		expect(pending([user, call(), { ...user, event_id: "u2" }])).toBeUndefined();
		expect(pending([user, call(), call()])).toBeUndefined();
		expect(pendingLocalAgentRequest(turn, [user, call()], ["c1", "c2"])).toBeUndefined();
		expect(
			pendingLocalAgentRequest({ ...turn, targets: [...turn.targets, ...turn.targets] }, [user, call()], ["c1"]),
		).toBeUndefined();
	});
});
