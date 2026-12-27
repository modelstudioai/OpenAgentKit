import { KitError, type SessionEvent } from "@openagentkit/sdk/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { createInbox } from "../src/gateway/bailian/inbox.ts";
import { AgentAccessService } from "../src/service/shared/agent-access.ts";
import { testConfig } from "./helpers/config.ts";
import { loginHeaders, readLogin, testHeaders } from "./helpers/cookie.ts";
import { employeeHeaders, routeTestConfig } from "./helpers/route-subject.ts";
import { seedUsageMember } from "./helpers/usage-member.ts";
import { fixture } from "./helpers/yaml-draft.ts";

afterEach(() => {
	vi.unstubAllGlobals();
});
it("等待消息保留附件和版本，引导与撤回只操作同一事件，不重发消息", async () => {
	const calls: { url: string; method: string; body?: unknown }[] = [];
	const file = { type: "file", file_id: "file_1", filename: "data.csv" };
	const item = {
		event_id: "evt_1",
		version: 2,
		seq: 1,
		delivery: "next_turn",
		status: "pending",
		content: [{ type: "text", text: "old" }, file],
	};
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		calls.push({ url, method: init.method!, body: init.body ? JSON.parse(String(init.body)) : undefined });
		return Response.json(
			init.method === "GET"
				? { items: [item] }
				: { event_id: item.event_id, event_ids: [item.event_id], request_id: "req_1" },
		);
	});
	const gateway = createInbox({ baseUrl: "https://example.org", apiKey: "fixture-only" });
	expect((await gateway.inbox("s")).items[0]).toMatchObject({ text: "old", editable: true });
	const edit = { action: "edit" as const, event_id: "evt_1", text: "new", expected_version: 2 };
	await expect(gateway.updateInbox("s", { ...edit, expected_version: 1 })).rejects.toMatchObject({ code: "conflict" });
	await expect(
		gateway.updateInbox("s", edit, async () => {
			throw new KitError("forbidden", "读取附件后授权已变化");
		}),
	).rejects.toMatchObject({ code: "forbidden" });
	await gateway.updateInbox("s", edit);
	await gateway.updateInbox("s", { action: "steer", event_id: "evt_1" });
	await gateway.updateInbox("s", { action: "withdraw", event_id: "evt_1" });
	await gateway.deliver("s", { text: "new", delivery: "steer" });
	const path = "https://example.org/sessions/s/inbox/events/evt_1";
	expect(calls.filter((x) => x.method !== "GET")).toEqual([
		{ url: path, method: "POST", body: { expected_version: 2, content: [{ type: "text", text: "new" }, file] } },
		{ url: path + "/steer", method: "POST", body: undefined },
		{ url: path, method: "DELETE", body: undefined },
		{
			url: "https://example.org/sessions/s/events",
			method: "POST",
			body: expect.objectContaining({ delivery: "steer" }),
		},
	]);
});
it("REST 发送回执提取唯一用户事件，不能把多条或缺失回执视为成功", async () => {
	const gateway = createInbox({ baseUrl: "https://example.org", apiKey: "fixture-only" });
	const event = { id: "sevt_1", type: "message", role: "user", object: "message", status: "completed" };
	const request = vi
		.fn()
		.mockResolvedValueOnce(Response.json({ data: [event] }))
		.mockResolvedValueOnce(Response.json({ data: [event, event] }))
		.mockResolvedValueOnce(Response.json({ data: [] }));
	vi.stubGlobal("fetch", request);
	const send = () => gateway.deliver("s", { text: "test", delivery: "next_turn" });
	await expect(send()).resolves.toEqual({ event_ids: ["sevt_1"] });
	await expect(send()).rejects.toMatchObject({ code: "provider_error" });
	await expect(send()).rejects.toMatchObject({ code: "provider_error" });
	expect(request).toHaveBeenCalledTimes(3);
});
it("本人可管理排队消息，编辑冲突和撤回不影响另一条消息", async () => {
	const { app, services } = await fixture("mock", "main", routeTestConfig);
	try {
		await services.catalog.upsert({
			slug: "assistant",
			display_name: "Assistant",
			remote_agent_id: "agent_mock_assistant",
		});
		await services.catalog.setStatus("assistant", "listed");
		const { session_id } = await services.kitSessions.create("owner", { agent_slug: "assistant" });
		const request = (path: string, body?: unknown, user = "owner") =>
			app.request(`/api/kit/sessions/${session_id}${path ? `/${path}` : ""}`, {
				headers: { ...employeeHeaders(user), "content-type": "application/json", "x-kit-protocol-version": "3.0.0" },
				...(body ? { method: path ? "POST" : "PATCH", body: JSON.stringify(body) } : {}),
			});
		const preference = { text_steer_enabled: true };
		expect(await (await request("")).json()).toMatchObject({ data: { text_steer_enabled: false } });
		expect((await request("", preference, "other")).status).toBe(404);
		expect((await request("", { text_steer_enabled: "true" })).status).toBe(400);
		expect((await request("", { title: "改名", ...preference })).status).toBe(400);
		const send = async (text: string, delivery?: string) => {
			const response = await request("messages", { text, delivery });
			expect(response.status).toBe(202);
			return ((await response.json()) as { data: { event_ids: string[] } }).data.event_ids[0];
		};
		await send("多智能体");
		const direct = { text: "只能排队", delivery: "steer" };
		expect((await request("messages", direct)).status).toBe(403);
		const first = await send("补充", "next_turn"),
			second = await send("下一项", "next_turn");
		expect((await request("inbox", undefined, "other")).status).toBe(404);
		const change = { action: "edit", event_id: first, expected_version: 0, text: "只看华东" };
		expect((await request("inbox", change)).status).toBe(200);
		expect((await request("inbox", change)).status).toBe(409);
		const queue = async () => ((await (await request("inbox")).json()) as { data: { items: unknown[] } }).data.items;
		expect(await queue()).toMatchObject([{ event_id: first, version: 1, text: "只看华东" }, { event_id: second }]);
		expect((await request("inbox", { action: "withdraw", event_id: second })).status).toBe(200);
		const steer = { action: "steer", event_id: first };
		expect((await request("inbox", steer)).status).toBe(403);
		expect(await queue()).toMatchObject([{ event_id: first }]);
		expect(await (await request("", preference)).json()).toMatchObject({ data: preference });
		expect(await (await request("", { title: "测试" })).json()).toMatchObject({
			data: { title: "测试", ...preference },
		});
		expect(await (await request("")).json()).toMatchObject({ data: { title: "测试", ...preference } });
		await send("调整当前任务", "steer");
		expect((await request("inbox", steer)).status).toBe(200);
		expect(await queue()).toEqual([]);
		expect((await request("", { text_steer_enabled: false })).status).toBe(200);
		expect((await request("messages", direct)).status).toBe(403);
		await services.kitSessions.interrupt("owner", session_id);
		await services.sessionIndex.setStatus(session_id, "archived");
		expect((await request("", preference)).status).toBe(409);
		const posts = vi.spyOn(services.gateway, "sendMessage");
		expect((await request("messages", { text: "不可排队", delivery: "next_turn" })).status).toBe(409);
		expect((await request("messages", { text: "不可引导", delivery: "steer" })).status).toBe(409);
		expect(posts).not.toHaveBeenCalled();
	} finally {
		await services.close();
	}
});

async function runningQueue() {
	const { services } = await fixture();
	const { catalog, kitSessions, gateway } = services;
	await catalog.upsert({ slug: "assistant", display_name: "Assistant", remote_agent_id: "agent_mock_assistant" });
	await catalog.setStatus("assistant", "listed");
	const { session_id: id } = await kitSessions.create("owner", { agent_slug: "assistant" });
	await kitSessions.setTextSteer("owner", id, true);
	await kitSessions.send("owner", id, { text: "多智能体 A" });
	const b = await kitSessions.send("owner", id, { text: "多智能体 B", delivery: "next_turn" });
	const hint = await kitSessions.send("owner", id, { text: "给 A 的补充", delivery: "next_turn" });
	async function changeTurn() {
		await gateway.interrupt(id);
		await vi.waitFor(() => expect(services.buffers.get(id)?.positions.has(b.event_ids[0]!)).toBe(true));
	}
	return { services, id, changeTurn, hint: hint.event_ids[0]! };
}

it.each(["direct", "promote"] as const)("%s 引导在初次读取会话时换轮，不能作用于 B", async (mode) => {
	const { services, id, hint, changeTurn } = await runningQueue();
	const { gateway, kitSessions, sessionIndex } = services;
	try {
		const read = sessionIndex.get.bind(sessionIndex);
		vi.spyOn(sessionIndex, "get").mockImplementationOnce(async (...args) => {
			const row = await read(...args);
			await changeTurn();
			return row;
		});
		const send = vi.spyOn(gateway, "sendMessage");
		const update = vi.spyOn(gateway, "updateInbox");
		const result =
			mode === "direct"
				? kitSessions.send("owner", id, { text: "只给 A", delivery: "steer" })
				: kitSessions.inbox("owner", id, { action: "steer", event_id: hint });
		await expect(result).rejects.toMatchObject({ code: "conflict" });
		expect(send).not.toHaveBeenCalled();
		expect(update).not.toHaveBeenCalled();
		expect((await kitSessions.inbox("owner", id)).items[0]?.event_id).toBe(hint);
	} finally {
		await services.close();
	}
});

it.each(["direct", "promote"] as const)("%s 最后一次目录查权期间关闭引导，不能使用此前读取的设置", async (mode) => {
	const { services, id, hint } = await runningQueue();
	const { gateway, kitSessions } = services;
	const check = AgentAccessService.prototype.sessionAccess;
	const access = vi.spyOn(AgentAccessService.prototype, "sessionAccess");
	try {
		const get = gateway.getSession.bind(gateway);
		vi.spyOn(gateway, "getSession")
			.mockImplementationOnce(get)
			.mockImplementationOnce(async (sessionId) => {
				access.mockImplementationOnce(async function (this: AgentAccessService, ...args) {
					await kitSessions.setTextSteer("owner", id, false);
					return check.apply(this, args);
				});
				return get(sessionId);
			});
		const send = vi.spyOn(gateway, "sendMessage");
		const update = vi.spyOn(gateway, "updateInbox");
		const result =
			mode === "direct"
				? kitSessions.send("owner", id, { text: "只给 A", delivery: "steer" })
				: kitSessions.inbox("owner", id, { action: "steer", event_id: hint });
		await expect(result).rejects.toMatchObject({ code: "forbidden" });
		expect(send).not.toHaveBeenCalled();
		expect(update).not.toHaveBeenCalled();
	} finally {
		access.mockRestore();
		await services.close();
	}
});

it.each(["direct", "promote"] as const)("%s 最后一次查询远端详情期间关闭引导，不调用写接口", async (mode) => {
	const { services, id, hint } = await runningQueue();
	const { gateway, kitSessions } = services;
	try {
		const get = gateway.getSession.bind(gateway);
		vi.spyOn(gateway, "getSession")
			.mockImplementationOnce(get)
			.mockImplementationOnce(async (id) => {
				await kitSessions.setTextSteer("owner", id, false);
				return get(id);
			});
		const send = vi.spyOn(gateway, "sendMessage");
		const update = vi.spyOn(gateway, "updateInbox");
		const result =
			mode === "direct"
				? kitSessions.send("owner", id, { text: "只给 A", delivery: "steer" })
				: kitSessions.inbox("owner", id, { action: "steer", event_id: hint });
		await expect(result).rejects.toMatchObject({ code: "forbidden" });
		expect(send).not.toHaveBeenCalled();
		expect(update).not.toHaveBeenCalled();
	} finally {
		await services.close();
	}
});

it("客户端观察 A 后请求才到达 B，拒绝两种迟到的引导，匹配 B 的新请求正常执行", async () => {
	const { services, id, hint, changeTurn } = await runningQueue();
	const { gateway, kitSessions } = services;
	try {
		const first = services.buffers.get(id)!.latestStatus!.event_id!;
		await changeTurn();
		const second = services.buffers.get(id)!.latestStatus!.event_id!;
		expect(first).not.toBe(second);
		const send = vi.spyOn(gateway, "sendMessage");
		const update = vi.spyOn(gateway, "updateInbox");
		const direct = (expected_turn_id: string) =>
			kitSessions.send("owner", id, { text: "只调整当前轮", delivery: "steer", expected_turn_id });
		const promote = (expected_turn_id: string) =>
			kitSessions.inbox("owner", id, { action: "steer", event_id: hint, expected_turn_id });
		await expect(direct(first)).rejects.toMatchObject({ code: "conflict" });
		await expect(promote(first)).rejects.toMatchObject({ code: "conflict" });
		expect(send).not.toHaveBeenCalled();
		expect(update).not.toHaveBeenCalled();
		await direct(second);
		await promote(second);
		expect(send).toHaveBeenCalledOnce();
		expect(update).toHaveBeenCalledOnce();
	} finally {
		await services.close();
	}
});

it.each(["direct", "promote"])("%s 末次读取开关前目录已降权，阻止写入并保留等待项", async (mode) => {
	const { services, db } = await fixture("mock", "main", (env) =>
		testConfig({ ...env, KIT_AGENT_ACCESS_MODE: "enforced" }),
	);
	const { catalog, kitSessions, gateway, adminAgentAccess, sessionIndex } = services;
	try {
		const owner = "member_a";
		const now = new Date().toISOString();
		await seedUsageMember(
			db,
			{
				member_id: owner,
				username: owner,
				display_name: owner,
				has_password: true,
				status: "active",
				created_at: now,
				updated_at: now,
			},
			"unused",
		);
		const entry = await catalog.create({
			slug: "assistant",
			display_name: "Assistant",
			remote_agent_id: "agent_mock_assistant",
		});
		await catalog.setStatus("assistant", "listed");
		const grant = (permission: "read" | "use", base_revision: number) =>
			adminAgentAccess.save(
				entry.id,
				{
					base_revision,
					changes: [{ principal_type: "member", principal_id: owner, permission }],
				},
				"admin",
			);
		await grant("use", 0);
		const { session_id: id } = await kitSessions.create(owner, { agent_slug: "assistant" });
		await kitSessions.setTextSteer(owner, id, true);
		await kitSessions.send(owner, id, { text: "多智能体 A" });
		const hint = await kitSessions.send(owner, id, { text: "补充", delivery: "next_turn" });
		const get = gateway.getSession.bind(gateway);
		const read = sessionIndex.steerAccess.bind(sessionIndex);
		vi.spyOn(gateway, "getSession")
			.mockImplementationOnce(get)
			.mockImplementationOnce(async (id) => {
				vi.spyOn(sessionIndex, "steerAccess").mockImplementationOnce(async (...args) => {
					await grant("read", 1);
					return read(...args);
				});
				return get(id);
			});
		const send = vi.spyOn(gateway, "sendMessage");
		const update = vi.spyOn(gateway, "updateInbox");
		const result =
			mode === "direct"
				? kitSessions.send(owner, id, { text: "只给 A", delivery: "steer" })
				: kitSessions.inbox(owner, id, { action: "steer", event_id: hint.event_ids[0]! });
		await expect(result).rejects.toMatchObject({ code: "forbidden" });
		expect(send).not.toHaveBeenCalled();
		expect(update).not.toHaveBeenCalled();
		expect((await gateway.inbox!(id)).items[0]?.event_id).toBe(hint.event_ids[0]);
	} finally {
		await services.close();
	}
});

it.each(["direct", "promote"])("%s 没有既有连接，首次水合时换轮也不能转移旧指令", async (mode) => {
	const { services, id, hint } = await runningQueue();
	const { sessions, kitSessions, gateway, buffers } = services;
	try {
		await sessions.closeStreams();
		const list = gateway.listEvents.bind(gateway);
		vi.spyOn(gateway, "listEvents").mockImplementationOnce(async (...args) => {
			await gateway.interrupt(id);
			await vi.waitFor(() => expect(buffers.get(id)?.latestStatus?.metadata?.status).toBe("running"));
			return list(...args);
		});
		const send = vi.spyOn(gateway, "sendMessage");
		const update = vi.spyOn(gateway, "updateInbox");
		const result =
			mode === "direct"
				? kitSessions.send("owner", id, { text: "只给 A", delivery: "steer" })
				: kitSessions.inbox("owner", id, { action: "steer", event_id: hint });
		await expect(result).rejects.toMatchObject({ code: "conflict" });
		expect(send).not.toHaveBeenCalled();
		expect(update).not.toHaveBeenCalled();
		expect((await kitSessions.inbox("owner", id)).items[0]?.event_id).toBe(hint);
	} finally {
		await services.close();
	}
});

it.each(["无暂停", "审批恢复", "重新调度"])("旧轮起点被去重（%s），两种引导都须核实主轮终态", async (mode) => {
	const { services, id, hint, changeTurn } = await runningQueue();
	const { gateway, kitSessions } = services;
	try {
		const first = services.buffers.get(id)!.latestStatus!.event_id!;
		await changeTurn();
		// 按 Provider 去重视图，只保留最新的同 ID running。
		await services.sessions.closeStreams();
		const resumed: SessionEvent[] = [];
		if (mode !== "无暂停") {
			const pause =
				mode === "审批恢复" ? { status: "idle", stop_reason: { type: "requires_action" } } : { status: "rescheduling" };
			resumed.push(
				{ event_id: "pause", type: "session_status", metadata: pause },
				{ event_id: "resume", type: "session_status", metadata: { status: "running" } },
			);
		}
		const list = gateway.listEvents.bind(gateway);
		gateway.listEvents = async (...args) => {
			const page = await list(...args);
			const last = page.events.findLast((e) => e.type === "session_status" && e.metadata?.status === "running");
			return {
				...page,
				events: page.events
					.flatMap((e) => (e.event_id === first ? resumed : e))
					.map((e) => (e === last ? { ...e, event_id: first } : e)),
			};
		};
		const boundary = (await gateway.listEvents(id)).events.findLast(
			(e) => e.type === "session_status" && e.metadata?.status === "idle",
		)!.event_id!;
		const send = vi.spyOn(gateway, "sendMessage");
		const update = vi.spyOn(gateway, "updateInbox");
		const direct = (expected_turn_boundary?: string | null) =>
			kitSessions.send("owner", id, {
				text: "补充",
				delivery: "steer",
				expected_turn_id: first,
				expected_turn_boundary,
			});
		const promote = (expected_turn_boundary?: string | null) =>
			kitSessions.inbox("owner", id, {
				action: "steer",
				event_id: hint,
				expected_turn_id: first,
				expected_turn_boundary,
			});
		for (const value of [null, undefined, "different"]) {
			await expect(direct(value)).rejects.toMatchObject({ code: "conflict" });
			await expect(promote(value)).rejects.toMatchObject({ code: "conflict" });
		}
		expect(send).not.toHaveBeenCalled();
		expect(update).not.toHaveBeenCalled();
		await direct(boundary);
		await promote(boundary);
		expect(send).toHaveBeenCalledOnce();
		expect(update).toHaveBeenCalledOnce();
	} finally {
		await services.close();
	}
});

it("等待项转引导期间 A 结束并调度 B，保留待引导项且不向 B 发送", async () => {
	const { services } = await fixture();
	const { catalog, kitSessions, gateway } = services;
	try {
		await catalog.upsert({ slug: "assistant", display_name: "Assistant", remote_agent_id: "agent_mock_assistant" });
		await catalog.setStatus("assistant", "listed");
		const { session_id: id } = await kitSessions.create("owner", { agent_slug: "assistant" });
		await kitSessions.setTextSteer("owner", id, true);
		await kitSessions.send("owner", id, { text: "多智能体 A" });
		await kitSessions.send("owner", id, { text: "多智能体 B", delivery: "next_turn" });
		const hint = await kitSessions.send("owner", id, { text: "只给 A 的补充", delivery: "next_turn" });
		const get = gateway.getSession.bind(gateway);
		const read = vi
			.spyOn(gateway, "getSession")
			.mockImplementationOnce(get)
			.mockImplementationOnce(async (sessionId) => {
				await gateway.interrupt(sessionId);
				return get(sessionId);
			});
		const update = vi.spyOn(gateway, "updateInbox");
		const post = vi.spyOn(gateway, "sendMessage");
		const action = { action: "steer" as const, event_id: hint.event_ids[0]! };
		await expect(kitSessions.inbox("owner", id, action)).rejects.toMatchObject({ code: "conflict" });
		expect(read).toHaveBeenCalledTimes(2);
		expect((await get(id))?.status).toBe("running");
		expect((await kitSessions.inbox("owner", id)).items).toMatchObject([{ event_id: action.event_id }]);
		expect(update).not.toHaveBeenCalled();
		expect(post).not.toHaveBeenCalled();
		await kitSessions.inbox("owner", id, { action: "withdraw", event_id: action.event_id });
		await kitSessions.interrupt("owner", id);
	} finally {
		await services.close();
	}
});

it("会话删除等待在途编辑，阻止新引导和撤回，删除结果未知的保护在重启后仍然有效", async () => {
	const f = await fixture();
	const { gateway, kitSessions, catalog, sessions } = f.services;
	await catalog.upsert({ slug: "assistant", display_name: "Assistant", remote_agent_id: "agent_mock_assistant" });
	await catalog.setStatus("assistant", "listed");
	const { session_id: id } = await kitSessions.create("owner", { agent_slug: "assistant" });
	await kitSessions.setTextSteer("owner", id, true);
	const steer = { action: "steer" as const, event_id: "e" };
	let release!: () => void;
	const paused = new Promise<void>((resolve) => {
		release = resolve;
	});
	const post = vi
		.fn()
		.mockResolvedValue(undefined)
		.mockImplementationOnce(() => paused);
	gateway.updateInbox = post;
	const remove = vi.spyOn(gateway, "deleteSession").mockRejectedValueOnce(new Error("unknown"));
	const edit = kitSessions.inbox("owner", id, { action: "edit", event_id: "e", expected_version: 0, text: "编辑" });
	await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
	const deleting = expect(sessions.delete(id)).rejects.toMatchObject({ details: { deletion_uncertain: true } });
	try {
		await vi.waitFor(() =>
			expect(f.db.prepare("SELECT stage FROM kit_session_deletions WHERE session_id=?").get(id)?.stage).toBe(
				"preparing",
			),
		);
		await expect(kitSessions.inbox("owner", id, steer)).rejects.toMatchObject({ code: "conflict" });
		await expect(kitSessions.inbox("owner", id, { action: "withdraw", event_id: "e" })).rejects.toMatchObject({
			code: "conflict",
		});
		expect(remove).not.toHaveBeenCalled();
		expect(post).toHaveBeenCalledOnce();
	} finally {
		release();
		await edit;
		await deleting;
	}
	expect(remove).toHaveBeenCalledOnce();
	await f.restart();
	const retried = vi.spyOn(f.services.gateway, "updateInbox");
	try {
		await expect(f.services.kitSessions.inbox("owner", id, steer)).rejects.toMatchObject({ code: "conflict" });
		await expect(f.services.kitSessions.setTextSteer("owner", id, false)).rejects.toMatchObject({ code: "conflict" });
		expect(retried).not.toHaveBeenCalled();
	} finally {
		await f.services.close();
	}
});

it("Mock 撤回保留可对账的历史事件，随后开启限额不阻塞同成员的新会话", async () => {
	const { services } = await fixture();
	const { members, catalog, kitSessions, gateway, usageLimits } = services;
	try {
		const { member } = await members.create(
			{ username: "withdraw", display_name: "Owner", password: "Queue!Test2026", password_mode: "custom" },
			"admin",
		);
		const owner = member.member_id;
		await catalog.upsert({ slug: "assistant", display_name: "Assistant", remote_agent_id: "agent_mock_assistant" });
		await catalog.setStatus("assistant", "listed");
		const { session_id: id } = await kitSessions.create(owner, { agent_slug: "assistant" });
		await kitSessions.send(owner, id, { text: "多智能体" });
		const queued = await kitSessions.send(owner, id, { text: "下一项", delivery: "next_turn" });
		const eventId = queued.event_ids[0]!;
		await kitSessions.inbox(owner, id, { action: "withdraw", event_id: eventId });
		await kitSessions.interrupt(owner, id);
		const { events } = await gateway.listEvents(id);
		expect(events.find((event) => event.event_id === eventId)).toMatchObject({
			metadata: { ma_delivery: "canceled", kit_delivery: "next_turn" },
		});
		await usageLimits.setPolicy(
			{ monthly_tokens: 1000, monthly_active_seconds: null, daily_tokens: null, daily_active_seconds: null },
			"admin",
		);
		const other = await kitSessions.create(owner, { agent_slug: "assistant" });
		await expect(kitSessions.send(owner, other.session_id, { text: "继续" })).resolves.toMatchObject({
			accepted: true,
		});
	} finally {
		await services.close();
	}
});

it("有限额且余额充足的成员在活动轮排队会收到明确的 409，直接引导仍可用", async () => {
	const { app, services } = await fixture();
	try {
		const account = { username: "queued", password: "Queue!Test2026" };
		const { member } = await services.members.create(
			{ ...account, display_name: "Owner", password_mode: "custom" },
			"admin",
		);
		const login = await app.request("/api/kit/auth/login", {
			method: "POST",
			headers: { ...loginHeaders, "content-type": "application/json" },
			body: JSON.stringify(account),
		});
		const headers = testHeaders((await readLogin(login)).credential);
		const owner = member.member_id;
		await services.catalog.upsert({
			slug: "assistant",
			display_name: "Assistant",
			remote_agent_id: "agent_mock_assistant",
		});
		await services.catalog.setStatus("assistant", "listed");
		const { session_id: id } = await services.kitSessions.create(owner, { agent_slug: "assistant" });
		await services.kitSessions.setTextSteer(owner, id, true);
		await services.usageLimits.setPolicy(
			{ monthly_tokens: 10_000, monthly_active_seconds: null, daily_tokens: null, daily_active_seconds: null },
			"admin",
		);
		const state = await services.gateway.getSession(id);
		vi.spyOn(services.gateway, "getSession").mockResolvedValue({ ...state!, status: "running" });
		const post = vi.spyOn(services.gateway, "sendMessage").mockResolvedValue({ event_ids: ["supplement"] });
		const send = (delivery: string) =>
			app.request(`/api/kit/sessions/${id}/messages`, {
				headers: { ...headers, "content-type": "application/json", "x-kit-protocol-version": "3.0.0" },
				method: "POST",
				body: JSON.stringify({ text: "补充", delivery }),
			});
		const result = await send("next_turn");
		expect(result.status).toBe(409);
		expect(await result.json()).toMatchObject({
			error: { code: "conflict", details: { reason: "inbox_turn_running" } },
		});
		expect(post).not.toHaveBeenCalled();
		expect((await send("steer")).status).toBe(202);
		expect(post).toHaveBeenCalledOnce();
	} finally {
		await services.close();
	}
});

it("画面共享只临时开启本人当前会话的引导，换共享、撤回和到期时不修改文本偏好", async () => {
	const { services } = await fixture();
	const sessions = services.kitSessions;
	try {
		await services.catalog.upsert({
			slug: "assistant",
			display_name: "Assistant",
			remote_agent_id: "agent_mock_assistant",
		});
		await services.catalog.setStatus("assistant", "listed");
		const { session_id: id } = await sessions.create("owner", { agent_slug: "assistant" });
		const { session_id: other } = await sessions.create("owner", { agent_slug: "assistant" });
		const steer = (session = id) => sessions.send("owner", session, { text: "只看华东", delivery: "steer" });
		const open = async () => (await sessions.skydive("owner", id, { op: "share_open" })).channel!;
		const close = (channel: string) => sessions.skydive("owner", id, { op: "share_close", channel });
		const renew = (channel: string, session = id) => sessions.skydive("owner", session, { op: "share_renew", channel });
		await sessions.send("owner", id, { text: "多智能体" });
		const old = await open();
		await expect(steer(other)).rejects.toMatchObject({ code: "forbidden" });
		await expect(renew(old, other)).rejects.toMatchObject({ code: "conflict" });
		await expect(sessions.skydive("stranger", id, { op: "share_open" })).rejects.toMatchObject({ code: "not_found" });
		const current = await open();
		await close(old);
		await expect(renew(old)).rejects.toMatchObject({ code: "conflict" });
		await expect(steer()).resolves.toMatchObject({ accepted: true });
		expect((await sessions.detail("owner", id)).text_steer_enabled).toBe(false);
		await close(current);
		await expect(steer()).rejects.toMatchObject({ code: "forbidden" });
		await sessions.setTextSteer("owner", id, true);
		await close(await open());
		await expect(steer()).resolves.toMatchObject({ accepted: true });
		await expect(steer(other)).rejects.toMatchObject({ code: "forbidden" });
		await sessions.setTextSteer("owner", id, false);
		services.gateway.hasActiveVoice = (owner, session) => owner === "owner" && session === id;
		await expect(steer()).resolves.toMatchObject({ accepted: true });
		delete services.gateway.hasActiveVoice;
		const now = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);
		const channel = await open();
		clock.mockReturnValue(now + 20_000);
		await renew(channel);
		clock.mockReturnValue(now + 40_000);
		await renew(channel);
		clock.mockReturnValue(now + 70_000);
		await expect(renew(channel)).rejects.toMatchObject({ code: "conflict" });
		await expect(steer()).rejects.toMatchObject({ code: "forbidden" });
		clock.mockRestore();
		await sessions.interrupt("owner", id);
	} finally {
		await services.close();
	}
});
