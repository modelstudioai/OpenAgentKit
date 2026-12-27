import { createHash } from "node:crypto";
import type { SessionEvent } from "@openagentkit/sdk/protocol";
import { expect, it, vi } from "vitest";
import { fixture } from "./helpers/yaml-draft.ts";

it.each([false, true])("SQLite 重开后，状态复用且 B 回显迟到时拒绝两种旧引导（纯 SSE 重连 %s）", async (reconnect) => {
	const t = await fixture();
	const { catalog, kitSessions, gateway, buffers } = t.services;
	try {
		await catalog.upsert({ slug: "assistant", display_name: "Assistant", remote_agent_id: "agent_mock_assistant" });
		await catalog.setStatus("assistant", "listed");
		const { session_id: id } = await kitSessions.create("owner", { agent_slug: "assistant" });
		await kitSessions.setTextSteer("owner", id, true);
		// 同一状态原位变为 idle、running。自然结束没有 interrupt 可用来区分前后两轮。
		const list = gateway.listEvents.bind(gateway);
		const stream = gateway.streamEvents.bind(gateway);
		const normalize = (event: SessionEvent): SessionEvent => {
			if (event.type !== "session_status") return event;
			const stop = event.metadata?.status === "idle" ? { type: "end_turn" } : null;
			return { ...event, event_id: "run", metadata: { ...event.metadata, stop_reason: stop } };
		};
		gateway.listEvents = async (...args) => {
			const page = await list(...args);
			return { ...page, events: page.events.map(normalize) };
		};
		gateway.streamEvents = async function* (...args) {
			for await (const event of stream(...args)) if (event.type !== "interrupt") yield normalize(event);
		};
		const start = async (text: string, delivery?: "next_turn") =>
			(await kitSessions.send("owner", id, { text, delivery })).event_ids[0]!;
		const prior = reconnect ? await start("多智能体 P") : undefined;
		const a = await start("多智能体 A", reconnect ? "next_turn" : undefined);
		const b = await start("多智能体 B", "next_turn");
		const hint = await start("只给 A 的补充", "next_turn");
		// P 执行中断线。只重开实时订阅，不能为读取摘要主动拉取全量历史。
		const { sessions, sessionIndex } = t.services;
		if (reconnect) {
			await sessions.closeStreams();
			await sessionIndex.saveEndedInputHash(id, null, "f".repeat(64));
		}
		const history = vi.spyOn(gateway, "listEvents");
		const subscription = reconnect ? sessions.openStream(id) : undefined;
		try {
			if (subscription) {
				await subscription.next();
				await gateway.interrupt(id);
				await vi.waitFor(() => expect(buffers.get(id)?.positions.has(a)).toBe(true));
				expect(await sessionIndex.lastEndedInputHash(id)).toBe("f".repeat(64));
			}
			await gateway.interrupt(id);
			await vi.waitFor(() => expect(buffers.get(id)?.positions.has(b)).toBe(true));
			expect(history).not.toHaveBeenCalled();
		} finally {
			await subscription?.return(undefined);
		}
		// 普通发送返回后的后台流与纯订阅都要保存 A 的终态，关停需等写入完成。
		await sessions.closeStreams();
		const digest = createHash("sha256").update(a).digest("hex");
		expect(await sessionIndex.lastEndedInputHash(id)).toBe(digest);
		// 另一条旧连接仍基于空值提交，不得覆盖已经记下的 A。
		await t.services.sessionIndex.saveEndedInputHash(id, null, "0".repeat(64));

		// 仅远端 Provider 的会话与队列存续。重开同一 SQLite 文件，重建所有本地服务与缓冲区。
		await t.restart();
		const { gateway: remote, kitSessions: restarted } = t.services;
		remote.getSession = gateway.getSession;
		remote.streamEvents = gateway.streamEvents;
		remote.inbox = gateway.inbox;
		const user = (event_id: string): SessionEvent => ({ type: "message", role: "user", event_id });
		const run: SessionEvent = { type: "session_status", event_id: "run", metadata: { status: "running" } };
		const previous = prior
			? [user(prior), { ...run, event_id: "run-p" }, { ...run, event_id: "end-p", metadata: { status: "idle" } }]
			: [];
		remote.listEvents = async () => ({ events: [...previous, user(a), run], next_page_token: null });
		const send = vi.fn(gateway.sendMessage);
		remote.sendMessage = send;
		const update = vi.fn(gateway.updateInbox!);
		remote.updateInbox = update;
		const target = {
			expected_turn_id: "run",
			expected_turn_boundary: prior ? "end-p" : null,
			expected_turn_input_id: a,
		};
		const outcome = (request: Promise<unknown>) =>
			request.then(
				() => "accepted",
				(error) => error.code,
			);
		const direct = await outcome(restarted.send("owner", id, { text: "旧指令", delivery: "steer", ...target }));
		const promote = await outcome(restarted.inbox("owner", id, { action: "steer", event_id: hint, ...target }));
		expect({
			direct,
			promote,
			writes: [send.mock.calls.length, update.mock.calls.length],
			waiting: (await remote.inbox!(id)).items.map((item) => item.event_id),
		}).toEqual({ direct: "conflict", promote: "conflict", writes: [0, 0], waiting: [hint] });

		await t.services.sessions.closeStreams();
		const end: SessionEvent = { type: "session_status", event_id: "end", metadata: { status: "idle" } };
		remote.listEvents = async () => ({ events: [...previous, user(a), end, user(b), run], next_page_token: null });
		const fresh = { expected_turn_id: "run", expected_turn_boundary: "end", expected_turn_input_id: b };
		await restarted.send("owner", id, { text: "新指令", delivery: "steer", ...fresh });
		await restarted.inbox("owner", id, { action: "steer", event_id: hint, ...fresh });
		expect(send).toHaveBeenCalledOnce();
		expect(update).toHaveBeenCalledOnce();
		expect((await remote.inbox!(id)).items).toEqual([]);
		await t.services.sessionIndex.remove(id);
		await expect(restarted.send("owner", id, { text: "旧指令", delivery: "steer", ...target })).rejects.toMatchObject({
			code: "not_found",
		});
		expect(send).toHaveBeenCalledOnce();
	} finally {
		await t.services.close();
	}
});
