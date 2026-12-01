import { setDefaultFetch } from "@openagentpack/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSdkGateway } from "../src/gateway/sdk.ts";

const gateway = () => createSdkGateway({ apiKey: "provider-key", baseUrl: "https://ma.example.test" });
const tool = {
	type: "function",
	name: "local_read",
	description: "Read a file",
	parameters: { type: "object" },
} as const;
afterEach(() => setDefaultFetch(undefined));

describe("MA 本地工具的 SDK 合同", () => {
	it.each([undefined, 3])("原样保留原生策略并用读取到的同一版本创建会话（指定版本 %s）", async (agentVersion) => {
		const inherited = [
			{
				type: "builtin_toolkit",
				default_config: { enabled: false, permission_policy: { type: "always_ask" } },
				configs: [{ name: "read", enabled: true, params: { scope: "limited" }, policy_data: ["private"] }],
			},
			{
				type: "mcp_toolkit",
				mcp_server_name: "my-service",
				default_config: { enabled: true },
				configs: [{ name: "query" }],
			},
			{ ...tool, name: "remote_read", strict: false, provider_policy: { revision: 3 } },
		];
		const requests: { method?: string; url: string; body?: unknown }[] = [];
		setDefaultFetch(async (input, init) => {
			requests.push({
				method: init?.method,
				url: String(input),
				...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
			});
			return Response.json(
				init?.method === "POST" ? { id: "sesn_1" } : { id: "agent_1", version: 3, tools: inherited },
			);
		});
		const sdk = gateway();
		expect(await sdk.createSession({ agentId: "agent_1", agentVersion, maLocalTools: [tool] })).toEqual({
			session_id: "sesn_1",
			status: "idle",
		});
		expect(requests).toEqual([
			{ method: "GET", url: `https://ma.example.test/agents/agent_1${agentVersion ? "?version=3" : ""}` },
			{
				method: "POST",
				url: "https://ma.example.test/sessions",
				body: {
					agent: { id: "agent_1", version: 3, type: "agent_with_overrides", tools: [...inherited, tool] },
				},
			},
		]);
	});

	it("在 MA 会话函数描述中传入本机项目的工作区和后台启动方式", async () => {
		const requests: { url: string; payload?: { agent: { tools: (typeof tool)[]; system?: string } } }[] = [];
		const inherited = { ...tool, name: "remote_read" };
		setDefaultFetch(async (input, init) => {
			requests.push({ url: String(input), payload: init?.body ? JSON.parse(String(init.body)) : undefined });
			return Response.json(
				init?.method === "POST"
					? { id: "sesn_1" }
					: { id: "agent_1", version: 1, system: "原有指令", tools: [inherited] },
			);
		});
		await gateway().createSession({
			agentId: "agent_1",
			maLocalTools: [tool, { ...tool, name: "local_bash" }],
			maLocalWorkspace: { root: "/local", selection: { kind: "directory", path: "project" } },
		});
		const [readAgent, create] = requests;
		expect(readAgent?.url).toBe("https://ma.example.test/agents/agent_1");
		expect(create?.url).toBe("https://ma.example.test/sessions");
		const agent = create?.payload?.agent;
		expect(agent).not.toHaveProperty("system");
		expect(agent?.tools[0]).toEqual(inherited);
		expect(agent?.tools[1]?.description).toContain('"/local/project"');
		expect(agent?.tools[2]?.description).toContain("run_in_background: true");
	});

	it.each([
		["ID 不匹配", { id: "wrong", version: 3, tools: [] }, "provider_error"],
		["版本不匹配", { id: "agent_1", version: 4, tools: [] }, "provider_error"],
		["版本缺失", { id: "agent_1", tools: [] }, "provider_error"],
		["原有函数同名", { id: "agent_1", version: 3, tools: [tool] }, "conflict"],
		[
			"原有工具组内出现同名",
			{
				id: "agent_1",
				version: 3,
				tools: [{ type: "mcp_toolkit", mcp_server_name: "m", configs: [{ name: tool.name }] }],
			},
			"conflict",
		],
		["无法安全继承工具", { id: "agent_1", version: 3, tools: [{ type: "unrecognized", policy: "keep" }] }, "conflict"],
	])("%s 时拒绝创建，零 POST", async (_label, agent, code) => {
		const fetch = vi.fn(async () => Response.json(agent));
		setDefaultFetch(fetch);
		await expect(
			gateway().createSession({ agentId: "agent_1", agentVersion: 3, maLocalTools: [tool] }),
		).rejects.toMatchObject({ code });
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("仅在顶层 tools 缺失时读取旧版 config.tools，保留显式空数组", async () => {
		const inherited = { type: "builtin_toolkit", default_config: { enabled: false } };
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(
				Response.json({ id: "agent_1", version: 1, config: { tools: [inherited], other: "private" } }),
			)
			.mockResolvedValueOnce(Response.json({ id: "sesn_1" }))
			.mockResolvedValueOnce(Response.json({ id: "agent_1", version: 2, tools: [], config: { tools: [inherited] } }))
			.mockResolvedValueOnce(Response.json({ id: "sesn_2" }))
			.mockResolvedValueOnce(Response.json({ id: "agent_1", version: 3, tools: null, config: { tools: [inherited] } }));
		setDefaultFetch(fetch);
		const sdk = gateway();
		const input = { agentId: "agent_1", maLocalTools: [tool] };
		await sdk.createSession(input);
		await sdk.createSession(input);
		await expect(sdk.createSession(input)).rejects.toMatchObject({ code: "conflict" });
		expect(JSON.parse(fetch.mock.calls[1]?.[1].body).agent).toEqual({
			id: "agent_1",
			version: 1,
			type: "agent_with_overrides",
			tools: [inherited, tool],
		});
		expect(JSON.parse(fetch.mock.calls[3]?.[1].body).agent).toEqual({
			id: "agent_1",
			version: 2,
			type: "agent_with_overrides",
			tools: [tool],
		});
		expect(fetch).toHaveBeenCalledTimes(5);
	});
	it("显式无本地工具时仅发一次普通 MA 创建请求", async () => {
		const fetch = vi.fn(async () => Response.json({ id: "sesn_1" }));
		setDefaultFetch(fetch);
		await gateway().createSession({ agentId: "agent_1", maLocalTools: [] });
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(fetch).toHaveBeenCalledWith(
			"https://ma.example.test/sessions",
			expect.objectContaining({ body: JSON.stringify({ agent: "agent_1" }) }),
		);
	});

	it("本地执行历史逐字保留含凭据字符串的相对路径，公开历史仍脱敏", async () => {
		const args = { path: "records/provider-key.txt", offset: 2, limit: 1 };
		const event = {
			object: "message",
			role: "assistant",
			type: "function_call",
			id: "f",
			status: "completed",
			content: [{ type: "data", data: { call_id: "c", name: "local_read", arguments: args } }],
		};
		const fetch = vi.fn(async () => Response.json({ data: [event], next_page: "next_2" }));
		setDefaultFetch(fetch);
		const sdk = gateway();
		const options = { pageToken: "next_1", limit: 12, signal: new AbortController().signal };
		const privatePage = await sdk.maLocalActions!.listEvents("sesn_1", options);
		const publicPage = await sdk.listEvents("sesn_1", options);
		for (const [page, expected] of [
			[privatePage, args],
			[publicPage, { ...args, path: "records/[REDACTED].txt" }],
		] as const) {
			expect(page.next_page_token).toBe("next_2");
			expect(page.events[0]?.metadata?.tool_input).toEqual(expected);
			expect(page.events[0]?.content?.[0]?.data).toMatchObject({ arguments: expected });
		}
		expect(JSON.stringify(publicPage)).not.toContain("provider-key");
		expect(fetch.mock.calls[0]).toEqual(fetch.mock.calls[1]);
		setDefaultFetch(async () => new Response("private provider-key and file path", { status: 503 }));
		await expect(sdk.maLocalActions!.listEvents("sesn_1", options)).rejects.toMatchObject({
			code: "provider_error",
			retryable: true,
			message: "查询会话历史暂时失败，请稍后重试",
		});
	});
	it("读取私有 Session 快照，只取函数名及当前待处理调用", async () => {
		const agent = {
			id: "agent_1",
			tools: [tool, { ...tool, name: "other_function" }, { type: "builtin_toolkit", name: "irrelevant" }],
		};
		const stop = { type: "requires_action", pending_call_ids: ["approval_1", "call_1"], pending_batch_id: "batch_1" };
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(
				Response.json({ id: "sesn_1", agent, status: "idle", stop_reason: stop, metadata: { secret: "private" } }),
			)
			.mockResolvedValueOnce(Response.json({ id: "sesn_1", agent, status: "running", stop_reason: stop }))
			.mockResolvedValueOnce(Response.json({ id: "other", agent, status: "idle", stop_reason: stop }));
		setDefaultFetch(fetch);
		const actions = gateway().maLocalActions!;
		const signal = new AbortController().signal;
		expect(await actions.readState("sesn_1", signal)).toEqual({
			registered: ["local_read", "other_function"],
			pendingCallIds: ["approval_1", "call_1"],
			batchId: "batch_1",
		});
		expect(await actions.readState("sesn_1", signal)).toEqual({
			registered: ["local_read", "other_function"],
			pendingCallIds: [],
		});
		await expect(actions.readState("sesn_1", signal)).rejects.toMatchObject({ code: "provider_error" });
	});

	it("现代 MA 使用函数专属 ID，混合审批和显式空函数集不会激活本机工具", async () => {
		const agent = { tools: [tool] };
		const stop = {
			type: "requires_action",
			pending_function_call_ids: ["f"],
			pending_call_ids: ["builtin"],
			pending_batch_id: "b",
		};
		setDefaultFetch(
			vi
				.fn()
				.mockResolvedValueOnce(Response.json({ id: "sesn_1", status: "idle", agent, stop_reason: stop }))
				.mockResolvedValueOnce(
					Response.json({
						id: "sesn_1",
						status: "idle",
						agent,
						stop_reason: { ...stop, pending_function_call_ids: [] },
					}),
				),
		);
		const actions = gateway().maLocalActions!;
		const signal = AbortSignal.timeout(1000);
		expect(await actions.readState("sesn_1", signal)).toEqual({
			registered: ["local_read"],
			pendingCallIds: ["f"],
			hasPendingApprovals: true,
		});
		expect(await actions.readState("sesn_1", signal)).toEqual({
			registered: ["local_read"],
			pendingCallIds: [],
			hasPendingApprovals: true,
		});
	});

	it.each([true, false])("SDK 以工具身份回填单一结构化结果，错误标志 %s", async (isError) => {
		const fetch = vi.fn(async () => Response.json({ data: [{ id: "out_1" }] }));
		setDefaultFetch(fetch);
		await gateway().maLocalActions!.postResult(
			"sesn_1",
			"call_1",
			{ output: '{"ok":false}', isError },
			new AbortController().signal,
		);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(fetch).toHaveBeenCalledWith(
			"https://ma.example.test/sessions/sesn_1/events",
			expect.objectContaining({
				method: "POST",
				body: JSON.stringify({
					input: [
						{
							type: "function_call_output",
							role: "tool",
							content: [{ type: "data", data: { call_id: "call_1", output: '{"ok":false}' } }],
							...(isError ? { is_error: true } : {}),
						},
					],
				}),
			}),
		);
	});

	it.each([
		{ data: [] },
		{ data: [{ id: "out_1", type: "message" }] },
		{ data: [{ id: "out_1", type: "function_call_output", content: [{ type: "data", data: { call_id: "wrong" } }] }] },
	])("200 回执为空或与调用不符时保留未知状态", async (response) => {
		const fetch = vi.fn(async () => Response.json(response));
		setDefaultFetch(fetch);
		await expect(
			gateway().maLocalActions!.postResult(
				"sesn_1",
				"call_1",
				{ output: "private result", isError: false },
				new AbortController().signal,
			),
		).rejects.toMatchObject({
			code: "provider_error",
			message: "无法确认本地工具结果是否已送达",
		});
		expect(fetch).toHaveBeenCalledTimes(1);
	});
	it.each([
		[401, false],
		[403, false],
		[429, true],
		[503, true],
	] as const)("状态 GET 与结果 POST 的 HTTP %i 保留只读订阅重连分类", async (status, retryable) => {
		const fetch = vi.fn(async () => new Response("credential and result body", { status }));
		setDefaultFetch(fetch);
		const actions = gateway().maLocalActions!;
		const signal = new AbortController().signal;
		await expect(actions.readState("sesn_1", signal)).rejects.toMatchObject({
			code: "provider_error",
			retryable,
			message: "获取本地工具调用状态失败",
		});
		await expect(
			actions.postResult("sesn_1", "call_1", { output: "private result", isError: false }, signal),
		).rejects.toMatchObject({ code: "provider_error", retryable, message: "无法确认本地工具结果是否已送达" });
		expect(fetch).toHaveBeenCalledTimes(2);
	});
	it("网络断开允许重新观察，快照协议错误不会触发无限重连", async () => {
		const fetch = vi
			.fn()
			.mockRejectedValueOnce(new TypeError("private transport error"))
			.mockResolvedValueOnce(Response.json({ id: "wrong", agent: { tools: [] }, status: "idle" }))
			.mockResolvedValueOnce(Response.json({ data: [] }));
		setDefaultFetch(fetch);
		const actions = gateway().maLocalActions!;
		const signal = new AbortController().signal;
		await expect(actions.readState("sesn_1", signal)).rejects.toMatchObject({ retryable: true });
		await expect(actions.readState("sesn_1", signal)).rejects.toMatchObject({ retryable: false });
		await expect(
			actions.postResult("sesn_1", "call_1", { output: "private result", isError: false }, signal),
		).rejects.toMatchObject({ retryable: true });
		expect(fetch).toHaveBeenCalledTimes(3);
	});
	it("已取消不执行，已发回填中止等待后不重发或暴露私有错误", async () => {
		const fetch = vi.fn(async () => new Response("sensitive body", { status: 503 }));
		setDefaultFetch(fetch);
		const actions = gateway().maLocalActions!;
		const result = { output: "private result", isError: false };
		await expect(actions.postResult("sesn_1", "call_1", result, AbortSignal.abort())).rejects.toThrow();
		expect(fetch).not.toHaveBeenCalled();
		await expect(actions.postResult("sesn_1", "call_1", result, new AbortController().signal)).rejects.toMatchObject({
			code: "provider_error",
			message: "无法确认本地工具结果是否已送达",
		});
		expect(fetch).toHaveBeenCalledTimes(1);

		let started!: () => void;
		const sent = new Promise<void>((resolve) => {
			started = resolve;
		});
		let finish!: (response: Response) => void;
		const unknown = vi.fn(async () => {
			started();
			return new Promise<Response>((resolve) => {
				finish = resolve;
			});
		});
		setDefaultFetch(unknown);
		const controller = new AbortController();
		const post = actions.postResult("sesn_1", "call_1", result, controller.signal);
		await sent;
		controller.abort();
		await expect(post).rejects.toThrow();
		finish(Response.json({ data: [] }));
		expect(unknown).toHaveBeenCalledTimes(1);
	});
});
