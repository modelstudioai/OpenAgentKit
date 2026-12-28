import { expect, it, vi } from "vitest";
import { employeeHeaders, routeTestConfig } from "./helpers/route-subject.ts";
import { setup, unlimited } from "./helpers/usage-limits.ts";
import { fixture } from "./helpers/yaml-draft.ts";

it.each(["messages", "inbox"] as const)(
	"%s 最后一次本地核对和发起写入之间不让出执行权，回执期间换轮仍保留受理结果",
	async (endpoint) => {
		const { services, app } = await fixture("mock", "main", routeTestConfig);
		const { kitSessions, gateway, sessions, catalog } = services;
		try {
			await catalog.upsert({ slug: "assistant", display_name: "Assistant", remote_agent_id: "agent_mock_assistant" });
			await catalog.setStatus("assistant", "listed");
			const { session_id: id } = await kitSessions.create("owner", { agent_slug: "assistant" });
			await kitSessions.setTextSteer("owner", id, true);
			const a = await kitSessions.send("owner", id, { text: "多智能体 A" });
			const b = await kitSessions.send("owner", id, { text: "多智能体 B", delivery: "next_turn" });
			const hint = await kitSessions.send("owner", id, { text: "补充", delivery: "next_turn" });
			const target = {
				expected_turn_id: services.buffers.get(id)?.latestStatus?.event_id,
				expected_turn_input_id: a.event_ids[0],
				expected_turn_boundary: null,
			};
			const watch = sessions.watchTurn.bind(sessions);
			let yielded: boolean | undefined;
			vi.spyOn(sessions, "watchTurn").mockImplementation((...args) => {
				const origin = watch(...args);
				return {
					...origin,
					unchanged(pending?: ReadonlySet<string>) {
						if (yielded === undefined) {
							yielded = false;
							queueMicrotask(() => {
								yielded = true;
							});
						}
						return origin.unchanged(pending);
					},
				};
			});
			const calls: (boolean | undefined)[] = [];
			const race = async <T>(post: () => Promise<T>) => {
				calls.push(yielded);
				const result = await post();
				await gateway.interrupt(id);
				await vi.waitFor(() => expect(services.buffers.get(id)?.positions.has(b.event_ids[0]!)).toBe(true));
				return result;
			};
			const send = gateway.sendMessage.bind(gateway);
			const promote = gateway.updateInbox!.bind(gateway);
			gateway.sendMessage = (...args) => race(() => send(...args));
			gateway.updateInbox = (...args) => race(() => promote(...args));
			const confirm = vi.spyOn(services.usageLimits, "confirmInboxAction");
			const body =
				endpoint === "messages"
					? { text: "补充 A", delivery: "steer" }
					: { event_id: hint.event_ids[0], action: "steer" };
			const response = await app.request(`/api/kit/sessions/${id}/${endpoint}`, {
				method: "POST",
				headers: { ...employeeHeaders("owner"), "content-type": "application/json", "x-kit-protocol-version": "3.0.0" },
				body: JSON.stringify({ ...body, ...target }),
			});
			expect(calls).toEqual([false]);
			expect(response.status).toBe(endpoint === "messages" ? 202 : 200);
			expect(await response.json()).toMatchObject({ data: { accepted: true, turn_unconfirmed: true } });
			expect(confirm).not.toHaveBeenCalled();
		} finally {
			await services.close();
		}
	},
);

it.each(["换轮", "详情已结束", "仍在等待", "回读失败", "队列读取失败", "同轮"] as const)(
	"回执后的历史%s，成员重放保留原回执且不重复计费或 POST",
	async (mode) => {
		const f = await setup();
		const a = await f.run("A");
		const input = { text: "补充", delivery: "steer" as const, clientMessageId: "same" };
		const target = {
			expectedTurnId: "running-1",
			expectedTurnInputId: a.event_ids[0],
			expectedTurnBoundary: null,
			unchanged: () => true,
		};
		const send = vi.fn(async () => {
			if (mode === "换轮") {
				f.complete();
				await f.send();
			}
			if (mode === "详情已结束") {
				f.complete();
				f.events.get("s")!.pop();
			}
			if (mode === "仍在等待") {
				f.events
					.get("s")!
					.push({ type: "message", role: "user", event_id: "guide", metadata: { ma_delivery: "pending" } });
			}
			if (mode === "队列读取失败") f.gateway.inbox = vi.fn().mockRejectedValueOnce(Error("offline"));
			if (mode === "回读失败") vi.mocked(f.gateway.listEvents).mockRejectedValueOnce(Error("offline"));
			return { event_ids: ["guide"] };
		});
		const result = await f.service.runSend("s", input, undefined, send, undefined, target);
		expect(result).toEqual({ event_ids: ["guide"], ...(mode !== "同轮" && { turn_unconfirmed: true }) });
		const row = await f.store.request("s", "inbox:same");
		expect(row?.status).toBe("accepted");
		expect(JSON.parse(row!.previous_status!)[7]).toBe(mode === "同轮" ? "steer" : "turn_unconfirmed");
		if (mode === "仍在等待") {
			await f.service.confirmInboxAction("member_a", "s", "guide", "withdraw");
			const updated = await f.store.request("s", "inbox:same");
			expect(JSON.parse(updated!.previous_status!)[7]).toBe("withdraw");
		}
		await expect(f.make().runSend("s", input, undefined, send, undefined, target)).resolves.toEqual(result);
		expect(send).toHaveBeenCalledOnce();
	},
);

it.each(["已换轮", "历史未回显但仍在队列", "限量成员切轮复用状态 ID"])("引导回执%s，按新轮证据分月", async (mode) => {
	const f = await setup();
	const reuse = mode === "限量成员切轮复用状态 ID";
	const waiting = mode === "历史未回显但仍在队列";
	if (reuse) await f.service.setPolicy({ ...unlimited, monthly_tokens: 1000 }, "admin");
	const a = await f.run("A");
	const events = f.events.get("s")!;
	const running = events.at(-1)!;
	if (reuse) running.created_at = "2026-10-31T23:59:00.000Z";
	f.time("2026-11-01T00:01:00.000Z");
	const result = await f.service.runSend(
		"s",
		{ text: "补充", delivery: "steer", clientMessageId: "G" },
		undefined,
		async () => {
			if (!waiting) f.complete();
			else
				f.gateway.inbox = vi.fn(f.gateway.inbox!).mockResolvedValueOnce({
					items: [{ event_id: "G", text: "补充", version: 1, seq: 1, editable: true }],
				});
			return { event_ids: ["G"] };
		},
		undefined,
		{
			expectedTurnId: "running-1",
			expectedTurnBoundary: null,
			expectedTurnInputId: a.event_ids[0],
			unchanged: () => true,
		},
	);
	expect(result).toEqual({ event_ids: ["G"], turn_unconfirmed: true });
	if (waiting) f.complete();
	await f.service.member("member_a");
	if (reuse) events.push({ ...running, created_at: "2026-11-01T00:01:01.000Z" });
	events.push({
		event_id: "G",
		type: "message",
		role: "user",
		metadata: { kit_delivery: "steer", event_status: "completed" },
	});
	if (!reuse) events.push({ event_id: "new", type: "session_status", metadata: { status: "running" } });
	f.complete("s", 300, 200, 5);
	await f.service.member("member_a");
	expect((await f.store.totals("member_a", "2026-10")).tokens).toBe(200);
	expect((await f.store.totals("member_a", "2026-11")).tokens).toBe(300);
});

it("本地最终核对失败时取消预留，网关零写入", async () => {
	const f = await setup();
	await f.run("A");
	const send = vi.fn(async () => ({ event_ids: ["never"] }));
	await expect(
		f.service.runSend(
			"s",
			{ text: "补充", delivery: "steer", clientMessageId: "blocked" },
			undefined,
			send,
			undefined,
			{
				expectedTurnId: "running-1",
				expectedTurnBoundary: null,
				unchanged: () => false,
			},
		),
	).rejects.toMatchObject({ code: "conflict" });
	expect(send).not.toHaveBeenCalled();
	expect(await f.store.request("s", "inbox:blocked")).toBeUndefined();
});
