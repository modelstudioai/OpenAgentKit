import {
	ClarificationStateSchema,
	eventDataOf,
	kitLocalFunctions,
	type LocalToolDefinition,
	type LocalToolOutput,
	type LocalToolState,
	type SessionEvent,
} from "@openagentkit/sdk/protocol";
import { setDefaultFetch } from "@openagentpack/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSdkGateway } from "../src/module/gateways.ts";
import { ComputerUseGrants } from "../src/service/staff/computer-use-grants.ts";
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
		expect((await message("请用本地工具读取 README.md")).status).toBe(202);
		const { mode, pending } = await get();
		expect(mode).toBe("preset");
		expect(pending).toMatchObject([{ name: "kit_local_catalog", arguments: {} }]);
		const { request_event_id: eventId, call_id: callId } = pending[0]!;
		const catalog = await submit({
			request_event_id: eventId,
			call_id: callId,
			output: JSON.stringify({ tools: [read] }),
			is_error: false,
		});
		expect(catalog.status).toBe(202);
		const [call] = (await get()).pending;
		expect(call).toMatchObject({
			name: "kit_local_call",
			arguments: { name: read.name, arguments: { path: "README.md" } },
		});
		// 主会话的本机请求不得指向不存在的子线程，否则界面会额外加载一条 404。
		expect(call?.session_thread_id).toBeUndefined();
		const { request_event_id, call_id, session_thread_id } = call!;
		return { request_event_id, call_id, session_thread_id, output: "synthetic-result", is_error: false };
	};
	return { app, get, message, submit, pending, path, headers, entry, services, id };
}

it.each([
	{ action: "send_dingtalk_self", recipient: "测试本人", message: "固定测试正文" },
	{ action: "send_hangzhou_weather_dingtalk_self", recipient: "测试本人", verify_only: true },
] as const)("桌面动作 $action 核对原调用和收件人且仅提交一次", async (action) => {
	const { app, headers, services, path } = await setup();
	const call = { request_event_id: "desktop-event", call_id: "desktop-call" };
	const task = {
		text: "读取测试窗口",
		action,
	} as const;
	const stream = vi.fn(
		async () =>
			new Response("data: [DONE]\n\n", {
				headers: { "Content-Type": "text/event-stream" },
			}),
	);
	services.gateway.streamComputerUse = stream;
	const pending = { ...call, name: "kit_local_call", arguments: { name: "kit_local_computer_use", arguments: task } };
	const lookup = vi.spyOn(services.kitSessions, "localTools").mockResolvedValue({ mode: "preset", pending: [pending] });
	const post = (route: string, payload: object) =>
		app.request(`${path}/computer-use/${route}`, {
			method: "POST",
			headers,
			body: JSON.stringify(payload),
		});
	const plan = { call, task, recipient_proof: "filter/conv/12345678:12345678" };
	const completion = {
		model: "qwen3.8-flash",
		stream: true,
		max_tokens: 3,
		messages: [{ role: "user", content: "isolated test" }],
	};
	const request = (authorization: string) => post("chat/completions", { call, authorization, completion });
	expect((await request("0".repeat(64))).status).toBe(428);
	expect(stream).not.toHaveBeenCalled();

	const prepared = await post("authorization", plan);
	expect(prepared.status).toBe(200);
	const {
		data: { confirm_token },
	} = (await prepared.json()) as { data: { confirm_token: string } };
	const changed = { ...task, action: { ...task.action, recipient: "其他人" } };
	expect((await post("authorization", { ...plan, task: changed, confirm_token })).status).toBe(409);
	if (action.action === "send_hangzhou_weather_dingtalk_self") {
		const escalated = { ...task, action: { action: action.action, recipient: action.recipient } };
		expect((await post("authorization", { ...plan, task: escalated, confirm_token })).status).toBe(409);
	}
	expect(
		(await post("authorization", { ...plan, recipient_proof: "filter/conv/fixture-b", confirm_token })).status,
	).toBe(428);
	expect((await request("0".repeat(64))).status).toBe(428);

	const approved = await post("authorization", { ...plan, confirm_token });
	expect(approved.status).toBe(200);
	const {
		data: { token },
	} = (await approved.json()) as { data: { token: string } };
	expect((await post("authorization", { ...plan, confirm_token })).status).toBe(428);
	const planned = await request(token);
	expect(planned.status).toBe(200);
	expect(await planned.text()).toContain("[DONE]");
	expect(
		(
			await post("chat/completions", {
				call: { ...call, session_thread_id: "different-thread" },
				authorization: token,
				completion,
			})
		).status,
	).toBe(409);

	lookup.mockResolvedValue({
		mode: "preset",
		pending: [{ ...pending, arguments: { ...pending.arguments, arguments: changed } }],
	});
	expect((await request(token)).status).toBe(428);
	lookup.mockResolvedValue({ mode: "preset", pending: [pending] });
	expect((await post("authorization", { ...plan, task: changed, commit_token: token })).status).toBe(409);
	expect(
		(await post("authorization", { ...plan, recipient_proof: "filter/conv/fixture-b", commit_token: token })).status,
	).toBe(409);
	expect((await post("authorization", { ...plan, commit_token: token })).status).toBe(200);
	expect((await post("authorization", { ...plan, commit_token: token })).status).toBe(409);
	expect((await request(token)).status).toBe(409);
	expect(stream).toHaveBeenCalledOnce();
});

it("桌面规划限制并发、累计预算和有效期，撤销后不能再次签发同一待办", () => {
	const grants = new ComputerUseGrants();
	const clock = vi.spyOn(Date, "now");
	try {
		clock.mockReturnValue(1000);
		const { token } = grants.issue("call", "scope");
		const first = grants.acquire("call", "scope", token, { max_tokens: 8000 });
		expect(() => grants.acquire("call", "scope", token, { max_tokens: 1 })).toThrow("正在规划");
		first.release();
		for (let index = 0; index < 3; index++) grants.acquire("call", "scope", token, { max_tokens: 8000 }).release();
		expect(() => grants.acquire("call", "scope", token, { max_tokens: 8000 })).toThrow("预算");
		expect(() => grants.commit("call", "scope", token)).toThrow("过期");
		expect(() => grants.issue("call", "scope")).toThrow("已有授权");

		const fresh = grants.issue("fresh", "scope");
		const active = grants.acquire("fresh", "scope", fresh.token, { max_tokens: 1 });
		grants.revoke("fresh", fresh.token);
		expect(active.signal.aborted).toBe(true);
		expect(() => grants.issue("fresh", "scope")).toThrow("已有授权");

		const forSession = '["tester","session","event","call",null]';
		const inSession = grants.issue(forSession, "scope");
		const stream = grants.acquire(forSession, "scope", inSession.token, { max_tokens: 1 });
		grants.revokeSession("tester", "session");
		expect(stream.signal.aborted).toBe(true);

		const expiring = grants.issue("expiring", "scope");
		clock.mockReturnValue(151_001);
		expect(() => grants.acquire("expiring", "scope", expiring.token, { max_tokens: 1 })).toThrow("过期");
	} finally {
		clock.mockRestore();
	}
});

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
		expect(outputs).toHaveLength(2);
		expect(outputs[1]).toMatchObject({ role: "tool", content: [{ type: "data", data: { output: result.output } }] });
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
		expect(statuses).toHaveLength(4);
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
						name: "kit_local_call",
						arguments: { name: read.name, arguments: { path: "README.md" } },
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

	it("分页历史中的旧调用、直接工具名、已有输出和平台审批都不能激活本地工具", async () => {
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
			event("direct", "function_call", read.name),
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

describe("百炼预置工具合同", () => {
	const gateway = () =>
		createSdkGateway({ apiKey: "fixture", baseUrl: "https://provider.example.test/api/v1/agentstudio" });
	const source = [{ type: "builtin_toolkit", configs: { search: true } }];
	const session = (tools?: unknown[]) => ({
		id: "sesn_1",
		status: "idle",
		environment_id: "env_1",
		agent: { id: "agent_1", version: 3, tools },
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
			return Response.json(session([...source, ...kitLocalFunctions()]));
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
