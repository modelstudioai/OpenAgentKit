import { expect, it } from "vitest";
import type { SessionEvent } from "./events.ts";
import { deriveApprovalState } from "./tool-approvals.ts";
import {
	composeWriteTarget,
	matchesWriteTarget,
	matchFileWrite,
	type WriteTarget,
	writeScope,
} from "./write-target.ts";

const output = "/mnt/session/outputs/TODO.md";
it.each([
	[{ location: "local" }, true, false],
	[{ location: "cloud" }, false, true],
	[{ location: "none" }, false, false],
	[{ location: "confirm" }, true, true],
	[{ location: "confirm", source: "inferred" }, false, false],
	[{ location: "local", path: "other.md" }, false, false],
	[{ location: "cloud", path: "/mnt/session/outputs/other.md" }, false, false],
] as const)("本机执行与云端审批共用写入范围 %j", (target, local, cloud) => {
	expect(matchesWriteTarget(target, "local", "TODO.md")).toBe(local);
	expect(matchesWriteTarget(target, "cloud", output)).toBe(cloud);
});

function turn(target: WriteTarget): SessionEvent {
	return {
		event_id: "turn",
		type: "message",
		role: "user",
		content: [{ type: "text", text: composeWriteTarget("生成清单", target) }],
	};
}
function request(args: unknown): SessionEvent {
	return {
		event_id: "r",
		type: "tool_approval_request",
		content: [
			{ type: "data", data: { name: "write", tool_type: "builtin", batch_id: "b", call_id: "write", arguments: args } },
		],
	};
}
function blocked(events: SessionEvent[], args: unknown = { file_path: output }) {
	const state = deriveApprovalState([...events, request(args)], {
		type: "session_status",
		metadata: {
			status: "idle",
			stop_reason: { type: "requires_action", pending_batch_id: "b", pending_call_ids: ["write"] },
		},
	});
	return state.requests[0]?.write_blocked;
}
it("直接引导不能覆盖原写入目标，排队消息即使显示 completed 也不能授权写入", () => {
	const cloud = turn({ location: "cloud", path: output });
	const hint = { ...turn({ location: "none" }), event_id: "hint", metadata: { kit_delivery: "steer" } };
	expect(blocked([cloud, hint])).toBe(false);
	const end = { type: "session_status", metadata: { status: "idle", stop_reason: "end_turn" } };
	expect(writeScope([cloud, hint, end])?.target).toEqual({ location: "cloud", path: output });
	expect(blocked([cloud, end, hint])).toBe(true);
	expect(blocked([cloud, { ...end, metadata: { status: "idle", stop_reason: "requires_action" } }, hint])).toBe(false);
	const queued = { ...cloud, event_id: "queued", metadata: { kit_delivery: "next_turn", event_status: "completed" } };
	expect(blocked([cloud, queued])).toBe(true);
	for (const ma_delivery of ["pending", "canceled"]) {
		const waiting = { ...queued, metadata: { ...queued.metadata, ma_delivery } };
		expect(blocked([cloud, waiting])).toBe(false);
		expect(blocked([turn({ location: "none" }), waiting])).toBe(true);
		expect(blocked([cloud, queued, { ...waiting, event_id: "other" }])).toBe(true);
	}
});

it("只认本轮主用户的范围，云端路径与审批参数必须唯一一致", () => {
	const local = turn({ location: "local", path: "TODO.md" });
	const cloud = turn({ location: "cloud", path: output });
	expect(
		blocked([local, { ...cloud, role: "assistant" }, { ...cloud, metadata: { session_thread_id: "sthr_child" } }]),
	).toBe(true);
	expect(blocked([local, cloud], JSON.stringify({ file_path: output }))).toBe(false);
	for (const file_path of [`${output}x`, `${output}/../TODO.md`, "/mnt/session/uploads/TODO.md", null]) {
		expect(blocked([cloud], { file_path })).toBe(true);
	}
	expect(blocked([cloud], "{")).toBe(true);
	expect(blocked([cloud], { file_path: output, path: "elsewhere" })).toBe(true);
	expect(blocked([turn({ location: "none" })])).toBe(true);
	expect(blocked([cloud, { ...request({ file_path: output }), event_id: "other" }])).toBe(true);
});
it("写入端待确认时，不能绕过同轮本机写请求、待答或跳过的澄清", () => {
	const t = turn({ location: "confirm" });
	const ask: SessionEvent = {
		type: "function_call",
		content: [{ type: "data", data: { call_id: "ask", name: "kit_ask_user" } }],
	};
	const skip: SessionEvent = {
		type: "function_call_output",
		content: [{ type: "data", data: { call_id: "ask", output: JSON.stringify({ status: "skipped", answers: [] }) } }],
	};
	expect(blocked([t])).toBe(false);
	expect(blocked([turn({ location: "confirm", source: "inferred" })])).toBe(true);
	expect(blocked([turn({ location: "local", path: "TODO.md", source: "inferred" })])).toBe(true);
	expect(blocked([turn({ location: "cloud", path: output, source: "inferred" })])).toBe(false);
	expect(blocked([t, ask])).toBe(true);
	expect(blocked([t, ask, skip])).toBe(true);
	expect(writeScope([t, ask, skip])?.unanswered).toBe(true);
	expect(
		blocked([
			t,
			{
				type: "function_call",
				content: [{ type: "data", data: { name: "kit_local_write", arguments: { path: "notes.md", content: "abc" } } }],
			},
		]),
	).toBe(true);
});
it("只有与原题逐项匹配、同线程且无错误的完整回答才能解除澄清等待", () => {
	const t = turn({ location: "confirm" });
	const questions = ["location", "name"].map((id) => ({ id, type: "text", prompt: id }));
	const ask: SessionEvent = {
		type: "function_call",
		content: [{ type: "data", data: { call_id: "q", name: "kit_ask_user", arguments: { questions } } }],
	};
	const reply = (...ids: string[]): SessionEvent => {
		const answers = ids.map((questionId) => ({ questionId, status: "answered", text: "已确认" }));
		const output = JSON.stringify({ status: "submitted", answers });
		return { type: "function_call_output", content: [{ type: "data", data: { call_id: "q", output } }] };
	};
	const complete = reply("name", "location");
	expect(blocked([t, ask, complete])).toBe(false);
	for (const output of [
		reply("name"),
		reply("other", "location"),
		reply("name", "name"),
		{ ...complete, metadata: { is_error: true } },
		{ ...complete, metadata: { session_thread_id: "sthr_2" } },
	]) {
		expect(blocked([t, ask, output])).toBe(true);
	}
	expect(blocked([t, ask, complete, complete])).toBe(true);
	const dynamic = { ...ask, metadata: { thread_id: "thrd_a" } };
	expect(blocked([t, ask, { ...complete, metadata: { thread_id: "thrd_main" } }])).toBe(false);
	expect(blocked([t, dynamic, { ...complete, metadata: { thread_id: "thrd_a" } }])).toBe(false);
	for (const metadata of [
		{ thread_id: "thrd_b" },
		{ thread_id: "thrd_a", session_thread_id: "thrd_b" },
		{ thread_id: "thrd_a", call_id: "other" },
		...["failed", "cancelled", "interrupted", "unknown"].map((event_status) => ({ thread_id: "thrd_a", event_status })),
	]) {
		const events = [t, dynamic, { ...complete, metadata }];
		expect(writeScope(events)?.unanswered).toBe(true);
		expect(blocked(events)).toBe(true);
	}
});

it("从 MA 实际待办提取操作和文件，通道、参数和本轮位置必须一致", () => {
	const ask = { location: "confirm" } as const;
	const local = { name: "kit_local_edit", arguments: { path: "notes.md" } };
	const cloud = { tool_type: "builtin", name: "write", arguments: JSON.stringify({ file_path: output }) };
	expect(matchFileWrite(ask, "local", local)).toEqual({ location: "local", operation: "edit", path: "notes.md" });
	expect(matchFileWrite(ask, "cloud", cloud)).toEqual({ location: "cloud", operation: "write", path: output });
	expect(matchFileWrite(ask, "cloud", local)).toBeUndefined();
	expect(matchFileWrite(ask, "local", cloud)).toBeUndefined();
	expect(matchFileWrite(ask, "cloud", { ...cloud, tool_type: "mcp" })).toBeUndefined();
	expect(
		matchFileWrite(ask, "local", { ...local, arguments: { path: "notes.md", file_path: output } }),
	).toBeUndefined();
	expect(matchFileWrite({ location: "none" }, "cloud", cloud)).toBeUndefined();
	expect(matchFileWrite({ location: "local" }, "cloud", cloud)).toBeUndefined();
	expect(matchFileWrite({ location: "cloud" }, "local", local)).toBeUndefined();
});
