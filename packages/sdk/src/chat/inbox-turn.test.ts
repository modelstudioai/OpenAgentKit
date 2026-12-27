import { describe, expect, it } from "vitest";
import type { SessionEvent } from "../protocol/events.ts";
import { createSessionStore } from "./session-store.ts";

const user = (event_id: string, delivery?: string): SessionEvent => ({
	type: "message",
	role: "user",
	event_id,
	metadata: { kit_delivery: delivery, event_status: "completed" },
	content: [{ type: "text", text: event_id }],
});
const status = (event_id: string, status: string, reason?: string): SessionEvent => ({
	type: "session_status",
	event_id,
	metadata: { status, stop_reason: { type: reason } },
});
const first = [user("a"), status("run-a", "running")];
const end = status("end-a", "idle", "end_turn");
const running = status("run-b", "running");
const wait = status("wait-b", "idle", "requires_action");

describe("Inbox 主轮投影", () => {
	it("首轮等到 running 才有目标，审批恢复不切轮，后续轮复用同一 ID 仍保留不同边界", () => {
		const store = createSessionStore("s");
		store.setConnection("connected");
		const pending = store.beginTurn({ text: "a" });
		store.acknowledgePending(pending.messageId, ["a"], pending.generation);
		store.applyEvent(user("a"));
		expect(store.getSnapshot()).toMatchObject({ phase: "running", providerTurn: null });
		const active = { status: "active", startEventId: "run-a", previousEndEventId: null, inputEventId: "a" };
		for (const event of [status("run-a", "running"), wait, status("resume", "running")]) {
			store.applyEvent(event);
			expect(store.getSnapshot().providerTurn).toEqual(active);
		}
		store.applyEvent(end);
		store.applyEvent(user("b", "next_turn"));
		store.applyEvent({ ...status("run-a", "running"), created_at: "2026-11-01T00:00:00Z" });
		expect(store.getSnapshot().providerTurn).toEqual({ ...active, previousEndEventId: "end-a", inputEventId: "b" });
	});
	it("等待项先占位，投递后按新的主输入核对，忽略已撤回和子线程的回显", () => {
		const store = createSessionStore("s");
		const b = user("b", "next_turn");
		for (const event of [
			...first,
			{ ...b, metadata: { ...b.metadata, ma_delivery: "pending" } },
			{ ...user("cancel"), metadata: { ma_delivery: "canceled" } },
			{ ...user("thread"), metadata: { thread_id: "sthr_child" } },
			user("steer", "steer"),
			user("hint", "next_turn"),
			wait,
			status("resume", "running"),
		])
			store.applyEvent(event);
		expect(store.getSnapshot().providerTurn).toMatchObject({ inputEventId: "a", startEventId: "run-a" });
		store.applyEvent(end);
		store.applyEvent(running);
		expect(store.getSnapshot().providerTurn).toMatchObject({ inputEventId: undefined });
		store.applyEvent(b);
		store.applyEvent({ ...b, content: [{ type: "text", text: "更新" }] });
		expect(store.getSnapshot().providerTurn).toMatchObject({ inputEventId: "b", startEventId: "run-b" });
	});

	it("主状态原位复用时，按主中断区分输入，多个未分隔的候选不能回退到 A", () => {
		const store = createSessionStore("s");
		const b = user("b", "next_turn");
		for (const event of first) store.applyEvent(event);
		for (const interrupted of [true, false]) {
			store.beginReplay();
			store.applyEvent(user("a"));
			if (interrupted) store.applyEvent({ type: "interrupt", event_id: "i" });
			store.applyEvent(b);
			store.applyEvent({ ...first[1]!, created_at: "2026-11-01T00:01:00Z" });
			store.finishReplay();
			expect(store.getSnapshot().providerTurn).toMatchObject({
				startEventId: "run-a",
				previousEndEventId: null,
				inputEventId: interrupted ? "b" : undefined,
			});
		}
	});

	it("连续流确认原位终态后原有输入失效，迟到的上一轮回显不能抢占新一轮", () => {
		const store = createSessionStore("s");
		for (const event of first) store.applyEvent(event);
		store.applyEvent(status("run-a", "idle", "end_turn"));
		store.applyEvent(status("run-a", "running"));
		store.applyEvent({ ...user("a"), content: [{ type: "text", text: "更新 A" }] });
		expect(store.getSnapshot().providerTurn).toMatchObject({ status: "active", inputEventId: undefined });
		store.applyEvent(user("b", "next_turn"));
		expect(store.getSnapshot().providerTurn).toMatchObject({
			status: "active",
			startEventId: "run-a",
			previousEndEventId: null,
			inputEventId: "b",
		});
	});

	it("终态缺失事件 ID 时不能退回首轮标记", () => {
		const store = createSessionStore("s");
		for (const event of [...first, { ...end, event_id: undefined }, running]) store.applyEvent(event);
		expect(store.getSnapshot().providerTurn).toEqual({
			status: "active",
			startEventId: "run-b",
			previousEndEventId: undefined,
		});
	});
	it("排队项先占位再实际投递，旧轮回复不会排在新用户消息后，后续同 ID 快照不再移动气泡", () => {
		const store = createSessionStore("s");
		const b = user("b", "next_turn");
		const pending = { ...b, metadata: { ...b.metadata, ma_delivery: "pending" } };
		const reply = (id: string): SessionEvent => ({ ...user(id), role: "assistant" });
		const delivered = [reply("reply-a"), end, b, running, reply("reply-b")];
		const expected = ["a", "assistant:reply-a", "b", "assistant:reply-b"];
		for (const event of [
			...first,
			pending,
			...delivered,
			pending,
			{ ...b, content: [{ type: "text", text: "第二项" }] },
		])
			store.applyEvent(event);
		expect(store.getSnapshot().messages.map((m) => m.id)).toEqual(expected);
		for (const history of [delivered, [pending, ...delivered], [pending, ...delivered.filter((e) => e !== b)]]) {
			store.beginReplay();
			for (const event of [...first, ...history]) store.applyEvent(event);
			store.finishReplay();
			expect(store.getSnapshot().messages.map((m) => m.id)).toEqual(expected);
		}
	});

	it("重连首帧为旧 pending，已投递的同 ID 用户消息仍只展示一次", () => {
		const store = createSessionStore("s");
		const active = user("b", "next_turn");
		const pending = { ...active, metadata: { ...active.metadata, ma_delivery: "pending" } };
		store.applyEvent(pending);
		expect(store.getSnapshot().messages).toHaveLength(0);
		store.applyEvent(active);
		store.beginReplay();
		store.applyEvent(pending);
		store.finishReplay();
		expect(store.getSnapshot().messages.map((m) => m.id)).toEqual(["b"]);
	});

	it.each(["steer", "next_turn"])(
		"%s 按新轮受理，用户回显和 running 以任意顺序到达都只显示一个气泡，保持执行直到新终态",
		(delivery) => {
			const echo = user("b", delivery);
			for (const order of [
				[echo, running],
				[running, echo],
			]) {
				const store = createSessionStore("s");
				store.setConnection("connected");
				for (const event of [...first, end]) store.applyEvent(event);
				const pending = store.beginTurn({ text: "b" });
				store.acknowledgePending(pending.messageId, ["b"], pending.generation);
				for (const event of order) {
					store.applyEvent(event);
					expect(store.getSnapshot()).toMatchObject({ phase: "running", canSend: false, turnRunning: true });
					expect(store.getSnapshot().messages).toHaveLength(2);
				}
				expect(store.getSnapshot().messages.map((message) => message.id)).toEqual(["a", "b"]);
				store.applyEvent(status("end-b", "idle", "end_turn"));
				expect(store.getSnapshot()).toMatchObject({ phase: "idle", canSend: true, turnRunning: false });
			}
		},
	);

	it.each(["running", "requires_action"])("停止后 reset 跨过原轮终态，在新轮 %s 时释放 stopping", (phase) => {
		const store = createSessionStore("s");
		for (const event of first) store.applyEvent(event);
		store.markStopping();
		store.beginReplay();
		const events = [...first, { type: "interrupt", event_id: "interrupted" }, end, user("b", "next_turn"), running];
		if (phase === "requires_action") events.push(wait);
		for (const event of events) store.applyEvent(event);
		expect(store.getSnapshot().phase).toBe("stopping");
		store.finishReplay();
		expect(store.getSnapshot()).toMatchObject({ phase, providerTurn: { status: "active", startEventId: "run-b" } });
		store.applyEvent(wait);
		expect(store.getSnapshot().phase).toBe("requires_action");
	});

	it("停止中同轮引导、等待审批与恢复不解除 stopping", () => {
		const store = createSessionStore("s");
		for (const event of first) store.applyEvent(event);
		store.markStopping();
		store.beginReplay();
		for (const event of [...first, user("hint", "next_turn"), wait, status("resume", "running")])
			store.applyEvent(event);
		store.finishReplay();
		expect(store.getSnapshot()).toMatchObject({ phase: "stopping", providerTurn: { startEventId: "run-a" } });
		store.clearStopping();
		expect(store.getSnapshot().phase).toBe("running");
	});

	it.each([true, false])("停止期间新轮复用原状态身份，断线恢复仍显示澄清（历史去重 %s）", (dedup) => {
		const store = createSessionStore("s");
		const a = { ...status("same", "running"), created_at: "2026-01-01T00:01:00Z" };
		const b = { ...a, created_at: "2026-01-01T00:02:00Z" };
		store.applyEvent(user("a"));
		store.applyEvent(a);
		store.markStopping();
		store.beginReplay();
		for (const event of [
			user("a"),
			...(dedup ? [] : [a]),
			status("end", "idle", "interrupted"),
			user("b", "next_turn"),
			b,
			wait,
		])
			store.applyEvent(event);
		store.finishReplay();
		expect(store.getSnapshot()).toMatchObject({
			phase: "requires_action",
			providerTurn: { status: "active", startEventId: "same", previousEndEventId: "end" },
		});
	});
});

const request: SessionEvent = {
	type: "tool_call",
	event_id: "request",
	role: "assistant",
	metadata: { call_id: "same", tool_name: "read", tool_input: { path: "a" }, thread_id: "thrd_a" },
};
const output: SessionEvent = {
	type: "tool_call_output",
	event_id: "output",
	role: "tool",
	metadata: { call_id: "same", tool_output: "读取失败", is_error: true, thread_id: "thrd_a" },
};
function tools(store: ReturnType<typeof createSessionStore>) {
	return store.getSnapshot().messages.flatMap((message) => message.parts.filter((part) => part.type === "tool"));
}

describe("工具回执归属", () => {
	it("缺少调用 ID 的旧版回执只合并同轮同线程唯一未完成的同类工具", () => {
		const old = { ...output, metadata: { ...output.metadata, tool_name: "read", call_id: undefined } };
		const store = createSessionStore("s");
		for (const event of [...first, request, user("hint", "steer"), old, end]) store.applyEvent(event);
		expect(tools(store)).toMatchObject([{ status: "error", input: { path: "a" }, output: "读取失败" }]);
		expect(store.getSnapshot().messages.map((m) => m.id)).toEqual(["a", "assistant:request", "hint"]);
		const concurrent = createSessionStore("s");
		const other = { ...request, event_id: "other", metadata: { ...request.metadata, call_id: "other" } };
		for (const event of [...first, request, user("hint", "steer"), other, old]) concurrent.applyEvent(event);
		expect(tools(concurrent).map((part) => part.status)).toEqual(["running", "running", "error"]);
	});
	it.each(["steer", "next_turn"])("%s 插入时保留可见气泡，实时和回放都将失败合并到原步骤", (delivery) => {
		for (const replay of [true, false]) {
			const store = createSessionStore("s");
			if (replay) store.beginReplay();
			for (const event of [...first, request, user("补充", delivery), output, end]) store.applyEvent(event);
			if (replay) store.finishReplay();
			expect(store.getSnapshot().messages.map((message) => message.id)).toEqual(["a", "assistant:request", "补充"]);
			expect(tools(store)).toMatchObject([{ input: { path: "a" }, output: "读取失败", status: "error" }]);
		}
	});

	it("主轮终态后，即使缺少用户回显或其晚于工具请求，复用同一调用 ID 的输出也只匹配新步骤", () => {
		const b = user("b", "next_turn");
		const next = { ...request, event_id: "request-b" };
		for (const order of [
			[b, running, next],
			[running, next, b],
			[running, next],
		]) {
			const store = createSessionStore("s");
			for (const event of [...first, request, end, ...order, output]) store.applyEvent(event);
			expect(tools(store)).toMatchObject([{ status: "done" }, { status: "error", output: "读取失败" }]);
			expect(tools(store)[0]?.output).toBeUndefined();
		}
	});
});
