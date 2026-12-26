import {
	ClarificationStateSchema,
	clarificationFunction,
	eventDataOf,
	kitLocalFunctions,
	type LocalToolDefinition,
	type LocalToolOutput,
	type LocalToolState,
	type SessionEvent,
} from "@openagentkit/sdk/protocol";
import { setDefaultFetch } from "@openagentpack/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localSourceRule } from "../src/gateway/bailian/sdk-write-protection.ts";
import { createSdkGateway } from "../src/module/gateways.ts";
import { employeeHeaders, routeTestConfig } from "./helpers/route-subject.ts";
import { seedUsageMember } from "./helpers/usage-member.ts";
import { fixture } from "./helpers/yaml-draft.ts";

const read: LocalToolDefinition = {
	type: "function",
	name: "kit_local_read",
	description: "读取授权目录中的文本",
	parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
};
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
	setDefaultFetch(undefined);
	for (const close of cleanup.splice(0)) await close();
});

async function setup(preset = true) {
	const { app, db, services, publishAgent } = await fixture("mock", "main", routeTestConfig);
	cleanup.push(() => services.close());
	const agentId = preset ? (await publishAgent()).agentId : "agent_mock_assistant";
	const now = new Date().toISOString();
	await seedUsageMember(
		db,
		{
			member_id: "owner",
			username: "owner",
			display_name: "Owner",
			has_password: true,
			status: "active",
			created_at: now,
			updated_at: now,
		},
		"unused",
	);
	const entry = await services.catalog.upsert({
		slug: "assistant",
		display_name: "Assistant",
		remote_agent_id: agentId,
	});
	await services.catalog.setStatus("assistant", "listed");
	const headers = {
		...employeeHeaders("owner"),
		"content-type": "application/json",
		"x-kit-protocol-version": "3.0.0",
	};
	const session = await services.kitSessions.create("owner", { agent_slug: "assistant" });
	const id = session.session_id;
	const base = `/api/kit/sessions/${id}`;
	const path = `${base}/local-tools`;
	const get = async () => {
		const response = await app.request(path, { headers });
		expect(response.status).toBe(200);
		return ((await response.json()) as { data: LocalToolState }).data;
	};
	const message = (text: string) =>
		app.request(`${base}/messages`, { method: "POST", headers, body: JSON.stringify({ text }) });
	const submit = (output: LocalToolOutput) =>
		app.request(`${path}/outputs`, { method: "POST", headers, body: JSON.stringify(output) });
	const pending = async () => {
		const sent = await message("请用本地工具读取 README.md");
		expect(sent.status).toBe(202);
		const { mode, pending, turn_event_id } = await get();
		expect(mode).toBe("preset");
		expect(turn_event_id).toBeTruthy();
		expect(await sent.json()).toMatchObject({ data: { event_ids: [turn_event_id] } });
		expect(pending).toMatchObject([{ name: read.name, arguments: { path: "README.md" } }]);
		const [call] = pending;
		// 主会话的本机请求不得指向不存在的子线程，否则界面会额外加载一条 404。
		expect(call?.session_thread_id).toBeUndefined();
		const { request_event_id, call_id, session_thread_id } = call!;
		return { request_event_id, call_id, session_thread_id, output: "synthetic-result", is_error: false };
	};
	return { app, get, message, submit, pending, path, headers, entry, services, id };
}

it("员工澄清只接受当前调用的结构化答案，并与本机回填隔离", async () => {
	const { app, headers, message, get, submit, services, id } = await setup();
	const path = `/api/kit/sessions/${id}/clarifications`;
	const read = async () => {
		const response = await app.request(path, { headers });
		expect(response.status).toBe(200);
		const body = (await response.json()) as { data: unknown };
		return ClarificationStateSchema.parse(body.data);
	};
	const respond = (body: unknown) =>
		app.request(`${path}/responses`, { method: "POST", headers, body: JSON.stringify(body) });
	const questions = [
		{
			id: "topic",
			prompt: "选择一个主题",
			type: "single",
			options: [
				{ id: "A", label: "主题 A" },
				{ id: "B", label: "主题 B" },
			],
		},
	];
	expect((await message(`kit_ask_user ${JSON.stringify({ questions })}`)).status).toBe(202);
	const [call] = (await read()).pending;
	expect(call?.questions).toEqual(questions);
	expect((await get()).pending).toEqual([]);
	const { request_event_id, call_id } = call!;
	const identity = { request_event_id, call_id };
	expect((await submit({ ...identity, output: "forbidden", is_error: false })).status).toBe(409);
	expect((await app.request(path, { headers: { ...headers, ...employeeHeaders("other") } })).status).toBe(404);
	const reply = { ...identity, status: "submitted", answers: [{ questionId: "topic", optionIds: ["A"] }] };
	expect((await respond({ ...reply, answers: [{ questionId: "topic", optionIds: ["C"] }] })).status).toBe(400);
	expect((await respond(reply)).status).toBe(202);
	expect((await respond(reply)).status).toBe(409);
	await vi.waitFor(async () => expect((await services.gateway.getSession(id))?.stop_reason?.type).toBe("end_turn"));
	const { events } = await services.gateway.listEvents(id);
	const outputs = events.filter((event) => event.type === "function_call_output");
	expect(outputs).toHaveLength(1);
	expect(JSON.parse(String(eventDataOf(outputs[0]!)?.output))).toEqual({
		status: "submitted",
		answers: [{ questionId: "topic", status: "answered", optionIds: ["A"] }],
	});
});

describe("员工会话本地 Function", () => {
	it("仅允许本人操作，待办期间阻止新消息，按请求与线程回填并恢复同一会话", async () => {
		const { pending, app, headers, path, get, submit, message, services, id } = await setup();
		const result = await pending();
		expect((await app.request(path, { headers: { ...headers, ...employeeHeaders("other") } })).status).toBe(404);
		expect((await message("新问题")).status).toBe(409);
		expect((await submit({ ...result, request_event_id: "stale" })).status).toBe(409);
		expect((await submit({ ...result, session_thread_id: "sthr_other" })).status).toBe(409);
		const first = await submit(result);
		expect(first.status).toBe(202);
		expect((await submit(result)).status).toBe(409);
		await vi.waitFor(async () => expect((await services.gateway.getSession(id))?.stop_reason?.type).toBe("end_turn"));
		const { events } = await services.gateway.listEvents(id);
		const outputs = events.filter((event) => event.type === "function_call_output");
		expect(outputs).toHaveLength(1);
		expect(outputs[0]).toMatchObject({ role: "tool", content: [{ type: "data", data: { output: result.output } }] });
		expect(await get()).toEqual({ mode: "preset", pending: [] });
	});

	it("无预置入口的 Agent 可以普通聊天，不提供 PUT 路由或受理本机回填", async () => {
		const { app, headers, path, get, message, services, submit, id } = await setup(false);
		const sent = vi.spyOn(services.gateway, "sendFunctionOutput");
		expect(await get()).toEqual({ mode: "unsupported", pending: [] });
		const put = await app.request(path, { method: "PUT", headers, body: JSON.stringify({ tools: [read] }) });
		expect(put.status).toBe(404);
		const output = await submit({ request_event_id: "event", call_id: "call", output: "test", is_error: false });
		expect(output.status).toBe(409);
		expect((await message("请用本地工具读取 README.md")).status).toBe(202);
		await vi.waitFor(async () => expect((await services.gateway.getSession(id))?.stop_reason?.type).toBe("end_turn"));
		expect(await get()).toEqual({ mode: "unsupported", pending: [] });
		expect(sent).not.toHaveBeenCalled();
		expect((await services.gateway.listEvents(id)).events.some((event) => event.type === "function_call")).toBe(false);
	});

	it("目录撤权与用户中断使原待办失效", async () => {
		const { pending, services, submit, id, get, entry, headers, path, app } = await setup();
		const result = await pending();
		await services.kitSessions.interrupt("owner", id);
		expect((await get()).pending).toEqual([]);
		expect((await submit(result)).status).toBe(409);
		await services.catalog.markDeletedAndDetachListing(entry.id);
		expect((await app.request(path, { headers })).status).toBe(403);
		expect((await submit(result)).status).toBe(403);
	});

	it("定向停止子线程后仍派发并接收主线程的 Function 待办", async () => {
		const { pending, services, get, submit } = await setup();
		const result = await pending();
		const list = services.gateway.listEvents.bind(services.gateway);
		services.gateway.listEvents = async (...args) => {
			const page = await list(...args);
			if (!page.next_page_token)
				page.events.push({
					type: "interrupt",
					role: "user",
					event_id: "child-interrupt",
					metadata: { thread_id: "thrd_main", session_thread_id: "sthr_child" },
				});
			return page;
		};
		expect((await get()).pending).toMatchObject([
			{ request_event_id: result.request_event_id, call_id: result.call_id },
		]);
		expect((await submit(result)).status).toBe(202);
	});

	it.each([
		{ conflict: false, outcome: "能从分页历史找回请求并完成回填" },
		{ conflict: true, outcome: "同一状态的待办与历史冲突时拒绝派发和回填" },
	])("断线重连后只收到最后一条状态，$outcome", async ({ conflict }) => {
		const { pending, services, get, submit, id, app, path, headers } = await setup();
		const { gateway, sessions, buffers } = services;
		const upstream = gateway.streamEvents;
		const streams = vi.spyOn(gateway, "streamEvents");
		expect((await get()).pending).toEqual([]);
		expect(streams).not.toHaveBeenCalled();
		const result = await pending();
		await sessions.closeStreams();
		expect(buffers.get(id)).toBeUndefined();

		const { events } = await gateway.listEvents(id);
		const statuses = events.filter((event) => event.type === "session_status");
		expect(statuses).toHaveLength(2);
		const history = gateway.listEvents;
		gateway.listEvents = (sid, options) => history(sid, { ...options, limit: 2 });
		const latest = structuredClone(statuses.at(-1)!);
		if (conflict)
			latest.metadata = {
				status: "idle",
				stop_reason: { type: "requires_action", pending_function_call_ids: ["other"] },
			};
		streams.mockClear().mockImplementation(async function* (sid, options) {
			yield latest;
			yield* upstream(sid, options);
		});
		// 无订阅时即使有待办，轮询也不创建连接或遗留缓存。
		expect((await get()).pending).toMatchObject([{ call_id: result.call_id }]);
		expect(streams).not.toHaveBeenCalled();
		expect(buffers.get(id)).toBeUndefined();

		const send = vi.spyOn(gateway, "sendFunctionOutput");
		const stream = sessions.openStream(id);
		try {
			expect((await stream.next()).value).toMatchObject({ type: "ready" });
			expect((await stream.next()).value).toMatchObject({ type: "event", data: latest });
			expect(buffers.get(id)?.events).toEqual([latest]);
			if (conflict) {
				expect((await app.request(path, { headers })).status).toBe(502);
				expect((await submit(result)).status).toBe(502);
				expect(send).not.toHaveBeenCalled();
			} else {
				expect((await get()).pending).toMatchObject([
					{
						call_id: result.call_id,
						request_event_id: result.request_event_id,
						name: read.name,
						arguments: { path: "README.md" },
					},
				]);
				expect((await submit(result)).status).toBe(202);
				expect(send).toHaveBeenCalledOnce();
				await vi.waitFor(async () => expect((await gateway.getSession(id))?.stop_reason?.type).toBe("end_turn"));
				expect((await get()).pending).toEqual([]);
			}
			expect(streams).toHaveBeenCalledOnce();
		} finally {
			await stream.return(undefined);
		}
	});

	it("分页历史中的旧调用、扩展直接工具名、已有输出和平台审批都不能激活本地工具", async () => {
		const { services, id, get } = await setup();
		const pending = ["old", "done", "direct", "call"];
		services.gateway.getLocalTools = async () => ({
			mode: "preset",
			status: "idle",
			requiresAction: true,
			pendingIds: pending,
		});
		const event = (call_id: string, type: string, name = "kit_local_catalog"): SessionEvent => ({
			event_id: `${type}_${call_id}`,
			type,
			role: "assistant",
			content: [{ type: "data", data: { call_id, name, arguments: "{}" } }],
		});
		const first: SessionEvent[] = [
			event("old", "function_call"),
			{ event_id: "user", type: "message", role: "user" },
			event("done", "function_call"),
			event("direct", "function_call", "kit_local_mcp_test"),
			event("call", "function_call"),
		];
		const second: SessionEvent[] = [
			event("done", "function_call_output"),
			{
				event_id: "approval",
				type: "tool_approval_request",
				role: "assistant",
				content: [
					{
						type: "data",
						data: {
							batch_id: "batch",
							call_id: "platform",
							name: "kit_local_catalog",
							arguments: "{}",
							tool_type: "builtin",
						},
					},
				],
			},
			{
				event_id: "status",
				type: "session_status",
				metadata: {
					status: "idle",
					stop_reason: {
						type: "requires_action",
						pending_function_call_ids: pending,
						pending_batch_id: "batch",
						pending_call_ids: ["platform"],
					},
				},
			},
		];
		services.gateway.listEvents = async (sid, opts) => {
			expect(sid).toBe(id);
			return opts?.pageToken ? { events: second, next_page_token: null } : { events: first, next_page_token: "more" };
		};
		expect(await get()).toEqual({
			mode: "preset",
			turn_event_id: "user",
			pending: [{ name: "kit_local_catalog", call_id: "call", request_event_id: "function_call_call", arguments: {} }],
		});
		expect(await services.kitSessions.approvals("owner", id)).toMatchObject({
			batch_id: "batch",
			pending_call_ids: ["platform"],
			requests: [{ call_id: "platform", actionable: true }],
		});
		// 缓存已观察到输出，Provider 详情和列表还未更新，不得再次投递给另一连接。
		services.buffers.append(id, event("call", "function_call_output"));
		expect((await get()).pending).toEqual([]);
	});

	it("两端并发回填同一请求时，服务端只提交一次", async () => {
		const { services, pending, submit } = await setup();
		const result = await pending();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const send = services.gateway.sendFunctionOutput;
		const posting = vi.spyOn(services.gateway, "sendFunctionOutput").mockImplementation(async (...args) => {
			await gate;
			return send(...args);
		});
		const first = submit(result);
		try {
			await vi.waitFor(() => expect(posting).toHaveBeenCalledOnce());
			expect((await submit({ ...result, output: "other" })).status).toBe(409);
		} finally {
			release();
		}
		expect((await first).status).toBe(202);
		expect(posting).toHaveBeenCalledOnce();
	});

	it("回填超时后即使再次提交也不重发 Provider 写请求", async () => {
		const { services, pending, submit } = await setup();
		const result = await pending();
		const send = vi.spyOn(services.gateway, "sendFunctionOutput").mockRejectedValue(new Error("disconnect"));
		expect((await submit(result)).status).toBeGreaterThanOrEqual(400);
		expect((await submit(result)).status).toBeGreaterThanOrEqual(400);
		expect(send).toHaveBeenCalledOnce();
	});
});

describe("本机请求的轮次和已回填清单", () => {
	const user = (event_id: string): SessionEvent => ({ event_id, type: "message", role: "user" });
	const request = (call_id: string, thread_id?: string, catalog = false): SessionEvent => ({
		event_id: `req_${call_id}`,
		type: "function_call",
		role: "assistant",
		metadata: { thread_id },
		content: [
			{
				type: "data",
				data: {
					call_id,
					name: catalog ? "kit_local_catalog" : "kit_local_call",
					arguments: catalog
						? "{}"
						: JSON.stringify({ name: "kit_local_mcp_lookup", arguments: { path: "README.md" } }),
				},
			},
		],
	});
	const output = (call_id: string, session_thread_id?: string): SessionEvent => ({
		event_id: `out_${call_id}`,
		type: "function_call_output",
		role: "tool",
		metadata: { session_thread_id },
		content: [{ type: "data", data: { call_id, output: JSON.stringify({ tools: [read] }) } }],
	});
	async function history() {
		const { services, get } = await setup();
		return async (events: SessionEvent[], pendingIds = ["read"]) => {
			services.gateway.getLocalTools = async () => ({
				mode: "preset",
				status: "idle",
				requiresAction: true,
				pendingIds,
			});
			services.gateway.listEvents = async () => ({
				events: [
					...events,
					{
						type: "session_status",
						event_id: "status",
						metadata: {
							status: "idle",
							stop_reason: { type: "requires_action", pending_function_call_ids: pendingIds },
						},
					},
				],
				next_page_token: null,
			});
			return get();
		};
	}

	it.each(["扩展", "读", "写"] as const)("%s 待办仍可见时，错误、未完成或歧义事件不能转成本机操作", async (group) => {
		const query = await history();
		const turn = user("u1");
		const call = request("read");
		const data = eventDataOf(call)!;
		if (group !== "扩展") {
			data.name = group === "读" ? "kit_local_read" : "kit_local_write";
			data.arguments = group === "读" ? { path: "a.txt" } : { path: "a.txt", content: "test" };
		}
		expect((await query([turn, call])).pending).toHaveLength(1);
		for (const invalid of [
			{ ...call, is_error: true },
			{ ...call, metadata: { is_error: true } },
			{ ...call, metadata: { event_status: "failed" } },
			{ ...call, content: [{ type: "data", data: { ...data, is_error: true } }] },
			{ ...call, content: [...call.content!, ...call.content!] },
		])
			expect((await query([turn, invalid])).pending).toEqual([]);
		for (const invalid of [
			{ ...turn, is_error: true },
			{ ...turn, metadata: { event_status: "in_progress" } },
		])
			expect((await query([invalid, call])).pending).toEqual([]);
	});

	it("动态主线程的清单请求、回执和具体调用必须使用同一原始线程", async () => {
		const query = await history();
		const round = (id: string) => ({ ...user(id), metadata: { thread_id: id } });
		const cat = request("cat", "thrd_A", true);
		const first = round("thrd_A");
		const second = round("thrd_B");
		const next = request("read", "thrd_B");
		// A 的清单和调用彼此匹配，但当前用户轮属于 B，不能沿用 A 的授权。
		for (const stale of [request("read", "thrd_A"), request("read", "thrd_A", true)]) {
			const state = await query([first, cat, output("cat", "thrd_A"), second, stale]);
			expect(state.pending).toEqual([]);
			expect(state.catalogs).toBeUndefined();
		}
		expect((await query([first, cat, output("cat", "thrd_A"), second, next])).catalogs).toBeUndefined();
		expect((await query([first, cat, output("cat", "thrd_B"), second, next])).catalogs).toBeUndefined();
		expect((await query([first, cat, output("cat", "thrd_A"), request("read", "thrd_A")])).catalogs).toEqual([
			expect.objectContaining({ session_thread_id: "thrd_A" }),
		]);
	});

	it("等待完整的主用户轮次，不从历史空页、缺 ID 或中断前的请求推断待办", async () => {
		const query = await history();
		const call = request("read");
		for (const events of [
			[],
			[call],
			[user(""), call],
			[user("u1"), call, user("u2")],
			[user("u1"), call, { type: "interrupt", event_id: "stop" }],
		]) {
			expect(await query(events)).toEqual({ mode: "preset", pending: [] });
		}
		expect(await query([user("u2"), call])).toEqual({
			mode: "preset",
			turn_event_id: "u2",
			pending: [expect.objectContaining({ call_id: "read" })],
		});
	});

	it("沿用上一轮清单，逐请求选择当时的最近回填，主线程缺省与 thrd_main 兼容且保留原身份", async () => {
		const query = await history();
		const events: SessionEvent[] = [
			user("u1"),
			request("first", "thrd_main", true),
			output("first"),
			request("child", "sthr_a", true),
			output("child", "sthr_a"),
			user("u2"),
			{ ...user("other"), metadata: { thread_id: "sthr_b" } },
			request("read"),
			request("in_a", "sthr_a"),
			request("in_b", "sthr_b"),
			request("next", undefined, true),
			output("next", "thrd_main"),
			request("later", "thrd_main"),
		];
		const state = await query(events, ["read", "in_a", "in_b", "later"]);
		expect(state.turn_event_id).toBe("u2");
		expect(state.pending).toHaveLength(4);
		expect(state.catalogs).toEqual([
			{
				request_event_id: "req_read",
				catalog_request_event_id: "req_first",
				catalog_call_id: "first",
				session_thread_id: "thrd_main",
			},
			{
				request_event_id: "req_in_a",
				catalog_request_event_id: "req_child",
				catalog_call_id: "child",
				session_thread_id: "sthr_a",
			},
			{ request_event_id: "req_later", catalog_request_event_id: "req_next", catalog_call_id: "next" },
		]);
	});

	it("同批清单回填和后续新清单不追认先前请求，重叠分页不改变请求位置", async () => {
		const query = await history();
		const call = request("read");
		const sameBatch = [user("u1"), request("cat", undefined, true), call];
		const before = await query(sameBatch, ["cat", "read"]);
		expect(before.pending).toHaveLength(2);
		expect(before.catalogs).toBeUndefined();
		const after = await query([...sameBatch, output("cat"), request("other", undefined, true), output("other"), call]);
		expect(after.pending).toHaveLength(1);
		expect(after.catalogs).toBeUndefined();
	});

	it("不采用错误、缺失、跨线程或身份冲突的清单证据", async () => {
		const query = await history();
		const catalog = request("cat", undefined, true);
		const result = output("cat");
		for (const events of [
			[result],
			[catalog],
			[result, catalog],
			[catalog, { ...result, is_error: true }],
			[catalog, { ...result, metadata: { event_status: "in_progress" } }],
			[catalog, { ...result, metadata: { event_status: "failed" } }],
			[catalog, { ...result, content: [{ type: "data", data: { call_id: "cat" } }] }],
			[catalog, output("cat", "sthr_a")],
			[catalog, { ...result, event_id: catalog.event_id }],
			[catalog, { ...request("other", undefined, true), event_id: catalog.event_id }, result],
			[catalog, { ...catalog, event_id: "another-request" }, result],
			[catalog, result, { ...result, event_id: "another-output" }],
		]) {
			const state = await query([user("u1"), ...events, request("read")]);
			expect(state.pending).toHaveLength(1);
			expect(state.catalogs).toBeUndefined();
		}
	});
});

describe("百炼预置工具合同", () => {
	const gateway = () =>
		createSdkGateway({ apiKey: "fixture", baseUrl: "https://provider.example.test/api/v1/agentstudio" });
	const source = [{ type: "builtin_toolkit", configs: { search: true } }];
	const session = (tools?: unknown[]) => ({
		id: "sesn_1",
		status: "idle",
		environment_id: "env_1",
		agent: { id: "agent_1", version: 3, tools, system: localSourceRule },
	});

	it.each([
		{ label: "未展开工具", tools: undefined },
		{ label: "只有云端工具", tools: source },
		{ label: "直接声明了单个工具", tools: [read] },
		{ label: "缺少调用入口", tools: kitLocalFunctions().slice(0, 1) },
		{ label: "入口重复", tools: [...kitLocalFunctions(), ...kitLocalFunctions()] },
		{ label: "入口参数不匹配", tools: kitLocalFunctions().map((tool) => ({ ...tool, parameters: {} })) },
	])("$label 时只读查询并返回不支持", async ({ tools }) => {
		const methods: string[] = [];
		setDefaultFetch(async (_input, init) => {
			methods.push(init?.method ?? "GET");
			return Response.json(session(tools));
		});
		expect(await gateway().getLocalTools("sesn_1")).toEqual({
			mode: "unsupported",
			status: "idle",
			requiresAction: false,
			pendingIds: [],
		});
		expect(methods).toEqual(["GET"]);
	});

	it("识别完整预置入口，只向原线程回填 function_call_output", async () => {
		const writes: unknown[] = [];
		setDefaultFetch(async (input, init) => {
			if (init?.method === "POST") {
				expect(String(input)).toContain("/sessions/sesn_1/events");
				writes.push(JSON.parse(String(init.body)));
				return Response.json({ data: [{ id: "accepted" }] });
			}
			const tools = [...source, ...kitLocalFunctions(), clarificationFunction()];
			if (String(input).includes("/agents/")) return Response.json({ id: "agent_1", version: 3, tools });
			return Response.json(session(tools));
		});
		const sdk = gateway();
		expect(await sdk.getLocalTools("sesn_1")).toMatchObject({ mode: "preset", pendingIds: [] });
		await sdk.sendFunctionOutput("sesn_1", {
			request_event_id: "request",
			session_thread_id: "sthr_1",
			call_id: "call",
			output: "denied",
			is_error: true,
		});
		expect(writes).toEqual([
			{
				input: [
					{
						type: "function_call_output",
						role: "tool",
						session_thread_id: "sthr_1",
						is_error: true,
						content: [{ type: "data", data: { call_id: "call", output: "denied" } }],
					},
				],
			},
		]);
	});
});
