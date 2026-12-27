import { describe, expect, it } from "vitest";
import type { SessionEvent } from "../protocol/index.ts";
import { createSessionStore } from "./session-store.ts";

const user: SessionEvent = { type: "message", role: "user", event_id: "turn" };
const call = (thread_id: string, type = "tool_call"): SessionEvent => ({
	type,
	role: "assistant",
	event_id: `${type}-${thread_id}`,
	metadata: { thread_id, call_id: "same", tool_name: "write" },
});
const approval = (thread_id: string): SessionEvent => ({
	type: "tool_approval_request",
	event_id: "request",
	metadata: { thread_id },
	content: [
		{ type: "data", data: { batch_id: "b", call_id: "same", name: "write", tool_type: "builtin", arguments: {} } },
	],
});
const waiting: SessionEvent = {
	type: "session_status",
	event_id: "wait",
	metadata: {
		status: "idle",
		stop_reason: { type: "requires_action", pending_batch_id: "b", pending_call_ids: ["same"] },
	},
};
const deny: SessionEvent = {
	type: "tool_approval_response",
	event_id: "response",
	role: "user",
	content: [{ type: "data", data: { batch_id: "b", call_id: "same", result: "deny" } }],
};

function replay(...events: SessionEvent[]) {
	const store = createSessionStore("test");
	store.beginReplay();
	for (const event of events) store.applyEvent(event);
	store.finishReplay();
	const states = () =>
		store
			.getSnapshot()
			.messages.flatMap((message) =>
				message.parts.filter((part) => part.type === "tool").map((part) => part.approvalStatus),
			);
	return { store, states };
}

describe("云端工具审批展示", () => {
	it("新轮复用审批批次和调用 ID 不继承旧提交标记和拒绝结果", () => {
		const { store, states } = replay(user, call("thrd_a"), approval("thrd_a"), waiting);
		store.setApprovalStatus("b", "same", "submitting");
		store.applyEvent(deny);
		expect(states()).toEqual(["denied"]);
		for (const event of [
			{ type: "session_status", event_id: "end", metadata: { status: "idle", stop_reason: "end_turn" } },
			{ ...user, event_id: "next", metadata: { kit_delivery: "next_turn" } },
			{ type: "session_status", event_id: "start", metadata: { status: "running" } },
			{ ...call("thrd_a"), event_id: "next-call" },
			{ ...approval("thrd_a"), event_id: "next-approval" },
			{ ...waiting, event_id: "next-wait" },
		])
			store.applyEvent(event);
		expect(states()).toEqual([undefined, "pending"]);
		expect(store.getSnapshot().approvals).toMatchObject([{ request_event_id: "next-approval", status: "pending" }]);
	});

	it.each([
		{ kit_delivery: "steer" },
		{ kit_delivery: "next_turn" },
		{ kit_delivery: "next_turn", ma_delivery: "pending" },
		{ kit_delivery: "next_turn", ma_delivery: "canceled" },
	])("同轮追加 %j 后原审批结果跨气泡保留，新轮复用调用 ID 不继承", (metadata) => {
		const hint = { ...user, event_id: "hint", metadata };
		const resume = { type: "session_status", event_id: "resume", metadata: { status: "running" } };
		const history = [user, call("thrd_a"), approval("thrd_a"), waiting, deny, resume];
		const { store, states } = replay(...history);
		store.applyEvent(hint);
		expect(states()).toEqual(["denied"]);
		expect(replay(...history, hint).states()).toEqual(["denied"]);
		store.applyEvent({
			type: "session_status",
			event_id: "end",
			metadata: { status: "idle", stop_reason: "end_turn" },
		});
		store.applyEvent({ ...resume, event_id: "next" });
		store.applyEvent({ ...call("thrd_a"), event_id: "new-request" });
		expect(states()).toEqual([undefined, undefined]);
	});

	it("主线程同名调用、MCP 及子线程不会串用身份，刷新后保留原始动态主线程", () => {
		const { store, states } = replay(
			user,
			call("thrd_main"),
			call("thrd_a"),
			call("thrd_a", "mcp_call"),
			approval("thrd_a"),
			waiting,
		);
		expect(states()).toEqual([undefined, "pending", undefined]);
		const [request] = store.getSnapshot().approvals;
		expect(request?.session_thread_id).toBeUndefined();
		store.setApprovals({
			batch_id: "b",
			pending_call_ids: ["same"],
			requires_action: true,
			requests: [{ ...request!, status: "pending" }],
		});
		expect(states()).toEqual([undefined, "pending", undefined]);
		expect(replay(user, call("thrd_main"), approval("thrd_b"), waiting).states()).toEqual([undefined]);
		expect(replay(user, call("thrd_main"), approval("sthr_a"), waiting).states()).toEqual([undefined]);
	});

	it("查询早于原始请求、回执线程冲突时只提示核对，不把决定套到其他线程", () => {
		const { store, states } = replay(user, call("thrd_main"), waiting);
		store.setApprovals({
			batch_id: "b",
			pending_call_ids: ["same"],
			requires_action: true,
			requests: [
				{
					batch_id: "b",
					call_id: "same",
					request_event_id: "request",
					name: "write",
					tool_type: "builtin",
					arguments: {},
					actionable: true,
				},
			],
		});
		expect(states()).toEqual(["stale"]);
		store.applyEvent(approval("thrd_main"));
		expect(states()).toEqual(["pending"]);
		store.applyEvent({ ...deny, metadata: { thread_id: "thrd_other" } });
		expect(states()).toEqual(["stale"]);
	});

	it("拒绝回执优先于本地提交状态，待办撤下或重放也不误报执行，工具结果到达后清理", () => {
		const history = [user, call("thrd_a"), approval("thrd_a"), waiting];
		const { store, states } = replay(...history);
		for (const status of ["submitting", "uncertain", "stale", "submitted"] as const) {
			store.setApprovalStatus("b", "same", status);
			expect(states()).toEqual([status]);
		}
		store.applyEvent(deny);
		expect(states()).toEqual(["denied"]);
		const resume = { type: "session_status", event_id: "resume", metadata: { status: "running" } };
		store.applyEvent(resume);
		expect(store.getSnapshot().approvals).toHaveLength(0);
		expect(states()).toEqual(["denied"]);
		expect(replay(...history, deny, resume).states()).toEqual(["denied"]);
		store.applyEvent(call("thrd_a", "tool_call_output"));
		expect(states()).toEqual([undefined]);
		store.applyEvent({ ...user, event_id: "next" });
		store.applyEvent({ ...call("thrd_a"), event_id: "new" });
		expect(states()).toEqual([undefined, undefined]);
	});
});
