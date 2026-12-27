import type { SessionEvent } from "@openagentkit/sdk/protocol";
import { describe, expect, it } from "vitest";
import { type AcceptedTurn, SessionRuntimeService } from "../src/service/shared/session/session-runtime.ts";
import { createEventBufferRegistry } from "../src/utils/event-buffer.ts";

const runtime = new SessionRuntimeService();

function status(value: string, id = "session-status"): SessionEvent {
	return { event_id: id, type: "session_status", metadata: { status: value, stop_reason: { type: "completed" } } };
}

function echo(clientMessageId: string): SessionEvent {
	return {
		event_id: clientMessageId,
		type: "message",
		role: "user",
		content: [],
		metadata: { client_message_id: clientMessageId },
	};
}

function acceptTurn(
	registry: ReturnType<typeof createEventBufferRegistry>,
	sessionId: string,
	clientMessageId: string,
) {
	const buffer = registry.ensure(sessionId);
	const turn: AcceptedTurn = {
		eventIds: [clientMessageId],
		previousStatus: runtime.statusMarker(buffer.latestStatus, buffer),
		clientMessageId,
		knownUserIds: new Set(
			buffer.events.filter((event) => event.role === "user").map((event) => event.event_id ?? event.type),
		),
		after: buffer.events.length,
		sequence: buffer.sequence + 1,
	};
	return turn;
}

describe("会话回合投影", () => {
	it("子线程收尾、输入和恢复都不能决定排队项的主轮归属", () => {
		const child = { thread_id: "sthr_child" };
		const queued = (id: string) => ({ ...echo(id), metadata: { kit_delivery: "next_turn" } });
		const events: SessionEvent[] = [
			status("running", "old"),
			{ type: "thread_status", metadata: { ...child, status: "idle" } },
			queued("supplement"),
			status("running", "resume"),
			status("idle", "end"),
			{ ...queued("child"), metadata: { ...child, kit_delivery: "next_turn" } },
			queued("next"),
			{ type: "thread_status", metadata: { ...child, status: "running" } },
		];
		expect(runtime.queueStarts(events)).toEqual(new Map());
		expect(runtime.queueStarts([...events, status("running", "new")])).toEqual(new Map([["next", "end"]]));
	});

	it("同 ID 由 running 经终态再变回 running，准入游标仍能识别换轮", () => {
		const registry = createEventBufferRegistry();
		const buffer = registry.seed("s", [status("running")]);
		const cursor = { epoch: buffer.epoch, sequence: buffer.sequence };
		const before = runtime.deliveryBoundary(buffer.events);
		registry.append("s", status("idle"));
		registry.append("s", status("running"));
		expect(runtime.deliveryBoundary(buffer.events)).toBe(before);
		expect(runtime.crossedTurn(cursor, buffer)).toBe(true);
	});

	it("排队项须有实际投递证据，首条新轮消息在 running 前出现时不能由旧 idle 结清", () => {
		const running = status("running", "A");
		const idle = status("idle", "A-end");
		const queued = { ...echo("B"), metadata: { kit_delivery: "next_turn", event_status: "completed" } };
		const request = { event_ids: '["B"]', previous_status: runtime.statusMarker(running) };
		const finished = (events: SessionEvent[]) =>
			runtime.requestFinished(
				events,
				events.findLast((event) => event.type === "session_status"),
				request,
			);
		expect(finished([running, queued, idle])).toBe(false);
		expect(finished([running, { ...queued, metadata: { kit_delivery: "steer" } }, idle])).toBe(true);
		expect(finished([running, idle, queued])).toBe(false);
		expect(finished([running, idle, queued, status("idle", "duplicate")])).toBe(false);
		expect(finished([running, idle, queued, status("running", "B-start"), status("idle", "B-end")])).toBe(true);
		expect(finished([running, idle, { ...queued, metadata: { ...queued.metadata, ma_delivery: "canceled" } }])).toBe(
			true,
		);
	});

	it("重放相同旧 idle 不能结束 pending turn，真实终态才清除它", () => {
		const registry = createEventBufferRegistry();
		const buffer = registry.ensure("s1");
		registry.seed("s1", [status("idle")]);
		const turn = acceptTurn(registry, "s1", "cm-1");
		expect(runtime.project(buffer, turn).status).toBe("running");
		registry.append("s1", echo("cm-1"));
		expect(runtime.project(buffer, turn).status).toBe("running");
		registry.append("s1", status("idle"));
		expect(runtime.project(buffer, turn)).toMatchObject({ status: "running", finished: false });
		registry.append("s1", status("running"));
		expect(runtime.project(buffer, turn).status).toBe("running");
		registry.append("s1", status("idle"));
		expect(runtime.project(buffer, turn)).toMatchObject({ status: "idle", finished: true });
	});

	it("尚无用户回显时旧 idle 也不能伪造本轮完成", () => {
		const registry = createEventBufferRegistry();
		const buffer = registry.ensure("s1");
		registry.seed("s1", [status("idle")]);
		const turn = acceptTurn(registry, "s1", "cm-2");
		registry.append("s1", status("idle"));
		expect(runtime.project(buffer, turn)).toMatchObject({ status: "running", finished: false });
	});

	it("没有 pending turn 时以 Provider 主状态推导，不凭详情 idle 覆盖历史 running", () => {
		const registry = createEventBufferRegistry();
		const buffer = registry.ensure("s1");
		registry.seed("s1", [status("running")]);
		expect(runtime.project(buffer, undefined).status).toBe("running");
	});
});
