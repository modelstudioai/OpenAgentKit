import { clarificationFunction, kitLocalFunctions } from "@openagentkit/sdk/protocol";
import { setDefaultFetch } from "@openagentpack/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { filesFromResources, workspaceBaseUrl } from "../src/gateway/bailian/bailian-rest.ts";
import { localSourceRule } from "../src/gateway/bailian/sdk-write-protection.ts";
import { createSdkGateway } from "../src/module/gateways.ts";

afterEach(() => {
	vi.unstubAllGlobals();
	setDefaultFetch(undefined);
});

/**
 * 保护的是「挂载回显 → kit 契约」的映射与 base url 推导：
 * 这条路径绕过 SDK（原因见 gateway/bailian/bailian-rest.ts 与 docs/research/bailian-session-file-mount.md），
 * 没有 SDK 类型兜底，映射写错会让 UI 显示不存在的挂载。
 */
describe("bailian REST 窄口子", () => {
	it("指定 Agent 版本必须写入 agent 对象；省略仍使用字符串，且文件不进创建载荷", async () => {
		const calls: { url: string; body: Record<string, unknown> }[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string, init: RequestInit) => {
				if (init.method !== "POST") return Response.json({ id: "agent-1", version: 1, tools: [] });
				calls.push({ url: input, body: JSON.parse(String(init.body)) });
				return Response.json({ id: "session-version", status: "idle" });
			}),
		);
		const sdk = createSdkGateway({ apiKey: "test-key", baseUrl: "https://provider.example.test/api/v1/agentstudio" });
		await sdk.createSession({
			agentId: "agent-1",
			agentVersion: 1,
			environmentId: "env-1",
			title: "历史版本调试",
			memoryStores: [{ memory_store_id: "memory-1", access: "read_only", instructions: "查阅" }],
			vaultIds: ["vault-1"],
		});
		await sdk.createSession({ agentId: "agent-1" });
		expect(calls).toEqual([
			{
				url: "https://provider.example.test/api/v1/agentstudio/sessions",
				body: {
					agent: { id: "agent-1", version: 1 },
					environment_id: "env-1",
					title: "历史版本调试",
					vault_ids: ["vault-1"],
					resources: [{ type: "memory_store", memory_store_id: "memory-1", access: "read_only", instructions: "查阅" }],
				},
			},
			{ url: "https://provider.example.test/api/v1/agentstudio/sessions", body: { agent: "agent-1" } },
		]);
	});

	it("workspaceBaseUrl：显式 base_url 去尾斜杠，否则由 workspace_id 推导", () => {
		expect(workspaceBaseUrl({ apiKey: "k", baseUrl: "https://example.com/api/v1/agentstudio/" })).toBe(
			"https://example.com/api/v1/agentstudio",
		);
		expect(workspaceBaseUrl({ apiKey: "k", workspaceId: "llm-x" })).toBe(
			"https://llm-x.cn-beijing.maas.aliyuncs.com/api/v1/agentstudio",
		);
		expect(() => workspaceBaseUrl({ apiKey: "k" })).toThrow(/BAILIAN_BASE_URL/);
	});

	it("filesFromResources：只取 file_resource，保留 mount_path，null 视为未指定", () => {
		expect(
			filesFromResources([
				{ type: "file_resource", file_id: "f1", mount_path: "/mnt/a.txt" },
				{ type: "file_resource", file_id: "f2", mount_path: null },
				{ type: "github_repository", file_id: "ignored" },
				{ type: "file_resource" },
			]),
		).toEqual([{ file_id: "f1", mount_path: "/mnt/a.txt" }, { file_id: "f2" }]);
		expect(filesFromResources(undefined)).toEqual([]);
	});
});

it.each([undefined, 3])("仅新建完整声明的会话合成来源规则并绑定实际版本 %s", async (version) => {
	const seen: unknown[] = [];
	const original = "保留整个原指令，脱敏示例 [redacted]。\n不要自行修改。  ";
	const tools = [...kitLocalFunctions(), clarificationFunction()];
	let system = original;
	setDefaultFetch(async () => Response.json({ id: "agent_1", version: 3, tools, system }));
	vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
		seen.push(JSON.parse(String(init.body)).agent);
		return Response.json({ id: "sesn_one", status: "idle" });
	});
	const sdk = createSdkGateway({ apiKey: "test-key", baseUrl: "https://provider.example.test/api/v1/agentstudio" });
	const create = () => sdk.createSession({ agentId: "agent_1", agentVersion: version });
	await create();
	system = `${original}\n${localSourceRule.split("\n")[0]}`;
	await create();
	system = `${original}\n${localSourceRule.split("\n").slice(0, 2).join("\n")}`;
	await create();
	system = `${original}\n${localSourceRule}`;
	await create();
	const expected = { type: "agent_with_overrides", id: "agent_1", version: 3, system };
	expect(seen).toEqual([expected, expected, expected, expected]);
	tools[0]!.description = "旧版本";
	await create();
	expect(seen[4]).toEqual(version ? { id: "agent_1", version } : "agent_1");
});

it("没有指令原文时沿用原始引用，失败响应不能回显原文或重发", async () => {
	const tools = [...kitLocalFunctions(), clarificationFunction()];
	const data = { id: "agent_1", version: 1, tools };
	let attach = false;
	setDefaultFetch(async () => Response.json({ ...data, ...(attach && { system: "private-instructions" }) }));
	const posts: unknown[] = [];
	vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
		const { agent } = JSON.parse(String(init.body));
		posts.push(agent);
		if (attach) return Response.json({ message: agent.system }, { status: 400 });
		return Response.json({ id: "sesn_a" });
	});
	const sdk = createSdkGateway({ apiKey: "test-key", baseUrl: "https://provider.example.test/api/v1/agentstudio" });
	const run = () => sdk.createSession({ agentId: data.id, agentVersion: 1 });
	await run();
	expect(posts).toEqual([{ id: data.id, version: 1 }]);
	attach = true;
	await expect(run()).rejects.toMatchObject({
		code: "provider_error",
		message: expect.not.stringContaining("private-instructions"),
	});
	expect(posts).toHaveLength(2);
});

it.each([{ status: "archived" }, { config: { tools: kitLocalFunctions().slice(0, 2) } }])(
	"不向归档或内外冲突的 Agent 合成会话指令 %j",
	async (extras) => {
		const tools = [...kitLocalFunctions(), clarificationFunction()];
		setDefaultFetch(async () => Response.json({ id: "agent_1", version: 3, system: "原始指令", tools, ...extras }));
		const requests: unknown[] = [];
		vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)).agent);
			return Response.json({ id: "sesn_a" });
		});
		const sdk = createSdkGateway({ apiKey: "test-key", baseUrl: "https://provider.example.test/api/v1/agentstudio" });
		await sdk.createSession({ agentId: "agent_1", agentVersion: 3 });
		expect(requests).toEqual([{ id: "agent_1", version: 3 }]);
	},
);

it("版本暂不可读不创建缺少来源规则的会话，用户重试后只创建一次", async () => {
	let down = true;
	const tools = [...kitLocalFunctions(), clarificationFunction()];
	setDefaultFetch(async () =>
		down
			? new Response(null, { status: 503 })
			: Response.json({ id: "agent_1", version: 3, tools, system: "original" }),
	);
	const post = vi.fn(async () => Response.json({ id: "sesn_a" }));
	vi.stubGlobal("fetch", post);
	const g = createSdkGateway({ apiKey: "fixture", baseUrl: "https://provider.example.test/api/v1/agentstudio" });
	await expect(g.createSession({ agentId: "agent_1" })).rejects.toMatchObject({
		code: "provider_error",
		retryable: true,
	});
	expect(post).not.toHaveBeenCalled();
	down = false;
	await g.createSession({ agentId: "agent_1" });
	expect(post).toHaveBeenCalledOnce();
});
