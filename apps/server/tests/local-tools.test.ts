import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	kitLocalFunctions,
	type LocalToolDefinition,
	type LocalToolOutput,
	type LocalToolState,
	type SessionEvent,
} from "@openagentkit/sdk/protocol";
import { setDefaultFetch } from "@openagentpack/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSdkGateway } from "../src/module/gateways.ts";
import { openDatabase } from "../src/store/db.ts";
import { createTestApp } from "./helpers/http.ts";
import { employeeHeaders, routeTestConfig } from "./helpers/route-subject.ts";
import { createKitServices } from "./helpers/services.ts";
import { seedUsageMember } from "./helpers/usage-member.ts";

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

async function setup() {
	const dir = mkdtempSync(join(tmpdir(), "kit-local-tools-"));
	const db = await openDatabase(dir);
	const services = createKitServices(
		routeTestConfig({ KIT_GATEWAY: "mock", KIT_DATA_DIR: dir, KIT_MONGODB_URL: "off" }),
		db,
	);
	cleanup.push(async () => {
		await services.close();
		rmSync(dir, { recursive: true, force: true });
	});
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
		remote_agent_id: "mock",
	});
	await services.catalog.setStatus("assistant", "listed");
	const app = createTestApp(services);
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
	const put = (tools: LocalToolDefinition[]) =>
		app.request(path, { method: "PUT", headers, body: JSON.stringify({ tools }) });
	const message = (text: string) =>
		app.request(`${base}/messages`, { method: "POST", headers, body: JSON.stringify({ text }) });
	const submit = (output: LocalToolOutput) =>
		app.request(`${path}/outputs`, { method: "POST", headers, body: JSON.stringify(output) });
	const pending = async () => {
		expect((await put([read])).status).toBe(200);
		expect((await message("读取 README.md")).status).toBe(202);
		const [call] = (await get()).pending;
		expect(call).toMatchObject({
			name: read.name,
			arguments: { path: "README.md" },
		});
		// 主会话的本机请求不得指向不存在的子线程，否则界面会额外加载一条 404。
		expect(call?.session_thread_id).toBeUndefined();
		const { request_event_id, call_id, session_thread_id } = call!;
		return { request_event_id, call_id, session_thread_id, output: "synthetic-result", is_error: false };
	};
	return { app, get, put, message, submit, pending, path, headers, entry, services, id };
}

describe("员工会话本地 Function", () => {
	it("仅允许本人操作，待办期间阻止新消息和配置覆盖，按请求与线程回填并恢复同一会话", async () => {
		const { pending, app, headers, path, get, put, submit, message, services, id } = await setup();
		const result = await pending();
		expect((await app.request(path, { headers: { ...headers, ...employeeHeaders("other") } })).status).toBe(404);
		expect((await put([])).status).toBe(409);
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
		expect((await put([])).status).toBe(200);
		expect(await get()).toEqual({ tools: [], pending: [] });
	});

	it("配置更新期间不允许新消息抢在会话工具回读之前发送", async () => {
		const { services, put, message } = await setup();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const update = services.gateway.updateLocalTools;
		const pending = vi.spyOn(services.gateway, "updateLocalTools").mockImplementation(async (...args) => {
			await gate;
			return update(...args);
		});
		const write = put([read]);
		try {
			await vi.waitFor(() => expect(pending).toHaveBeenCalledOnce());
			expect((await message("读取 README.md")).status).toBe(409);
		} finally {
			release();
		}
		expect((await write).status).toBe(200);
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
					{ call_id: result.call_id, request_event_id: result.request_event_id, arguments: { path: "README.md" } },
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

	it("分页历史中的旧调用、已有输出和平台审批都不能激活本地工具", async () => {
		const { services, id, get } = await setup();
		const pending = ["old", "done", "call"];
		services.gateway.getLocalTools = async () => ({
			mode: "preset",
			status: "idle",
			requiresAction: true,
			pendingIds: pending,
			tools: [],
		});
		const event = (call_id: string, type: string): SessionEvent => ({
			event_id: `${type}_${call_id}`,
			type,
			role: "assistant",
			content: [{ type: "data", data: { call_id, name: "kit_local_catalog", arguments: "{}" } }],
		});
		const first: SessionEvent[] = [
			event("old", "function_call"),
			{ event_id: "user", type: "message", role: "user" },
			event("done", "function_call"),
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
			tools: [],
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

describe("百炼会话级工具合同", () => {
	const gateway = () =>
		createSdkGateway({ apiKey: "fixture", baseUrl: "https://provider.example.test/api/v1/agentstudio" });
	const authorize = async () => {};
	const source = [{ type: "builtin_toolkit", configs: { search: true } }];
	const session = (tools: unknown[]) => ({
		id: "sesn_1",
		status: "idle",
		environment_id: "env_1",
		agent: { id: "agent_1", version: 3, tools },
	});

	it("普通会话没有展开工具时允许查询，禁止使用空列表覆盖未知配置", async () => {
		setDefaultFetch(async (_url, init) => {
			expect(init?.method).not.toBe("POST");
			return Response.json({ ...session([]), agent: { id: "agent_1", version: 3 } });
		});
		const sdk = gateway();
		expect((await sdk.getLocalTools("sesn_1")).tools).toEqual([]);
		await expect(sdk.updateLocalTools("sesn_1", [read], authorize)).rejects.toMatchObject({ code: "conflict" });
	});

	it("只替换本会话的工具，保留原声明并回读，回填仅发 function_call_output", async () => {
		let tools: unknown[] = source;
		const writes: unknown[] = [];
		setDefaultFetch(async (input, init) => {
			if (String(input).includes("/agents/")) return Response.json({ id: "agent_1", version: 3, tools: source });
			if (init?.method === "POST") {
				const body = JSON.parse(String(init.body));
				writes.push(body);
				if (String(input).endsWith("/events")) return Response.json({ data: [{ id: "accepted" }] });
				tools = body.agent.tools;
			}
			return Response.json(session(tools));
		});
		const sdk = gateway();
		await sdk.updateLocalTools("sesn_1", [read], authorize);
		expect((await sdk.getLocalTools("sesn_1")).tools).toEqual([read]);
		await sdk.updateLocalTools("sesn_1", [], authorize);
		await sdk.sendFunctionOutput("sesn_1", {
			request_event_id: "request",
			session_thread_id: "sthr_1",
			call_id: "call",
			output: "denied",
			is_error: true,
		});
		expect(writes).toEqual([
			{ agent: { tools: [...source, read] } },
			{ agent: { tools: source } },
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

	it("不支持动态配置时提示使用新发布的智能体，识别自动注册的入口后拒绝覆盖", async () => {
		const preset = kitLocalFunctions();
		let active = false;
		let posts = 0;
		setDefaultFetch(async (_input, init) => {
			if (init?.method === "POST") {
				posts++;
				return Response.json(
					{ error: { code: "invalid_parameter", message: "Field agent.tools[0].description is not supported." } },
					{ status: 400 },
				);
			}
			return Response.json(session(active ? preset : source));
		});
		const sdk = gateway();
		await expect(sdk.updateLocalTools("sesn_1", [read], authorize)).rejects.toThrow("新版 Kit");
		active = true;
		expect(await sdk.getLocalTools("sesn_1")).toMatchObject({ mode: "preset", tools: [] });
		await expect(sdk.updateLocalTools("sesn_1", [], authorize)).rejects.toMatchObject({ code: "conflict" });
		preset[1]!.parameters = {};
		await expect(sdk.getLocalTools("sesn_1")).rejects.toMatchObject({ code: "conflict" });
		expect(posts).toBe(1);
	});

	it("拒绝覆盖 Agent 原有同名函数，更新结果不明只回读不重发", async () => {
		let original = true;
		let posts = 0;
		setDefaultFetch(async (_url, init) => {
			if (init?.method === "POST") {
				posts++;
				throw new Error("lost reply");
			}
			if (String(_url).includes("/agents/")) return Response.json({ id: "agent_1", version: 3, tools: [read] });
			return Response.json(session(original ? [read] : source));
		});
		const sdk = gateway();
		await expect(sdk.updateLocalTools("sesn_1", [], authorize)).rejects.toMatchObject({ code: "conflict" });
		expect(posts).toBe(0);
		original = false;
		await expect(sdk.updateLocalTools("sesn_1", [read], authorize)).rejects.toThrow("结果未确认");
		expect(posts).toBe(1);
	});
});
