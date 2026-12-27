import { afterEach, expect, it, vi } from "vitest";
import { createInbox } from "../src/gateway/bailian/inbox.ts";
import { employeeHeaders, routeTestConfig } from "./helpers/route-subject.ts";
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
