import { setDefaultFetch } from "@openagentpack/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSdkGateway } from "../src/gateway/sdk.ts";
import { workspaceBaseUrl } from "../src/gateway/sdk-context.ts";
import { filesFromResources } from "../src/gateway/sdk-files.ts";

afterEach(() => setDefaultFetch(undefined));

describe("经上游 SDK 创建 MA 会话", () => {
	it("指定 Agent 版本必须写入 agent 对象；省略仍使用字符串，且文件不进创建载荷", async () => {
		const calls: { url: string; body: Record<string, unknown> }[] = [];
		setDefaultFetch(async (input, init) => {
			calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
			return Response.json({ id: "session-version", status: "idle" });
		});
		const sdk = createSdkGateway({ apiKey: "test-key", baseUrl: "https://provider.example.test/api/v1/agentstudio/" });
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

	it.each([400, 503])("上游返回 %i 时不重发创建请求，错误隐藏上游正文", async (status) => {
		const fetch = vi.fn(async () => new Response("private provider response", { status }));
		setDefaultFetch(fetch);
		const sdk = createSdkGateway({ apiKey: "test-key", workspaceId: "ws-test" });
		await expect(sdk.createSession({ agentId: "agent-1" })).rejects.toMatchObject({
			code: "provider_error",
			message: `创建会话失败（HTTP ${status}）`,
			retryable: status >= 500,
		});
		expect(fetch).toHaveBeenCalledTimes(1);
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
