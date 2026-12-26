import { tmpdir } from "node:os";
import {
	clarificationFunction,
	kitLocalFunctions,
	type ProjectAgentCreateInput,
	type PublicationReport,
} from "@openagentkit/sdk/protocol";
import { setDefaultFetch } from "@openagentpack/sdk";
import { afterEach, expect, it } from "vitest";
import { installPublicationTransport } from "../src/gateway/bailian/sdk-agent-publication.ts";
import { localSourceRule } from "../src/gateway/bailian/sdk-write-protection.ts";
import { initialDraftYaml } from "../src/gateway/shared/resource-draft/yaml-draft-document.ts";
import type { ProviderGateway } from "../src/gateway/types.ts";
import { createMockGateway, createSdkGateway } from "../src/module/gateways.ts";

afterEach(() => setDefaultFetch(undefined));

const sdk = () => createSdkGateway({ apiKey: "fixture", baseUrl: "https://provider.example.test/api/v1/agentstudio" });
const functions = [...kitLocalFunctions(), clarificationFunction()];
const read = { name: "read", enabled: true, permission_policy: { type: "always_allow" } };
const write = { name: "write", enabled: true, permission_policy: null };
const restricted = {
	type: "builtin_toolkit",
	mcp_server_name: null,
	default_config: { enabled: false, permission_policy: { type: "always_ask" } },
	configs: [read, write],
};
const agent = {
	id: "agent_1",
	version: 3,
	mcp_servers: [],
	skills: [],
	multiagent: null,
	tools: [restricted, ...functions],
};
const approvalPlan: ProjectAgentCreateInput["tools"] = {
	builtin: ["read", "write"],
	default_permission: "ask",
	permissions: { read: "allow" },
};

function session(snapshot: unknown, pinned?: unknown, fields: Record<string, unknown> = {}) {
	const paths: string[] = [];
	setDefaultFetch(async (input, init) => {
		const url = new URL(String(input));
		paths.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
		if (url.pathname.endsWith("/sessions/sesn_1")) {
			return Response.json({
				id: "sesn_1",
				environment_id: "env_1",
				status: "idle",
				agent: { system: localSourceRule, ...(snapshot as object) },
				...fields,
			});
		}
		return pinned ? Response.json(pinned) : new Response(null, { status: 404 });
	});
	return { paths, readState: () => sdk().getLocalTools("sesn_1") };
}

it("本机入口在会话和固定版本均具备完整声明时启用，声明顺序可不同", async () => {
	const { readState, paths } = session({ ...agent, tools: [...agent.tools].reverse() }, agent);
	expect(await readState()).toMatchObject({ mode: "preset", writeProtection: "approval", clarification: true });
	expect(paths).toEqual([
		"GET /api/v1/agentstudio/sessions/sesn_1",
		"GET /api/v1/agentstudio/agents/agent_1?version=3",
	]);
});

it("只保留旧版澄清，旧包装或缺项、重复和被改写的入口不能执行本机工具", async () => {
	const local = kitLocalFunctions();
	const ask = clarificationFunction();
	const oldAsk = { ...ask, description: "旧版的澄清说明" };
	const old = local.filter((tool) => ["kit_local_catalog", "kit_local_call"].includes(tool.name));
	const first = local.find((tool) => tool.name === "kit_local_read")!;
	for (const invalid of [
		[restricted, ...old, oldAsk],
		[restricted, ...local, oldAsk],
		[restricted, ...local.filter((tool) => tool !== first), ask],
		[...agent.tools, first],
		[...agent.tools, { ...first, name: "kit_local_foreign" }],
		[...local.map((tool) => (tool === first ? { ...tool, parameters: {} } : tool)), ask],
		[...local.map((tool) => (tool === first ? { ...tool, description: "旧说明" } : tool)), ask],
	]) {
		const snapshot = { ...agent, tools: invalid };
		const current = session(snapshot, agent);
		expect(await current.readState()).toMatchObject({ mode: "unsupported", clarification: true });
		expect(current.paths).toHaveLength(1);
		const pinnedMismatch = await session(agent, snapshot).readState();
		expect(pinnedMismatch.mode).toBe("unsupported");
		expect(pinnedMismatch.writeProtection).toBeUndefined();
	}
	for (const tools of [local, [...local, ask, ask], [...local, { ...ask, parameters: {} }]]) {
		const state = await session({ ...agent, tools }, agent).readState();
		expect(state.mode).toBe("unsupported");
		expect(state.clarification).toBeUndefined();
	}
});

it("会话覆盖或固定版本多出云工具时仅保留普通本机能力，不扩展写入保护", async () => {
	for (const extra of [
		{ tools: [...agent.tools, { type: "function", name: "lookup" }] },
		{ tools: [...agent.tools, { type: "mcp_toolkit" }] },
		{ skills: [{ skill_id: "runner" }] },
		{ mcp_servers: [{ name: "remote" }] },
		{ multiagent: { type: "coordinator", agents: [{ id: "child" }] } },
	]) {
		const mixed = { ...agent, ...extra };
		for (const [current, pinned] of [
			[mixed, agent],
			[agent, mixed],
			[mixed, mixed],
		]) {
			const state = await session(current, pinned).readState();
			expect(state.mode).toBe("preset");
			expect(state.writeProtection).toBeUndefined();
		}
	}
});

it.each([
	["组级 ask 和 read 覆盖", restricted, "approval"],
	[
		"单工具审批",
		{
			...restricted,
			default_config: { enabled: false },
			configs: [read, { name: "edit", enabled: true, permission_policy: "always_ask" }],
		},
		"approval",
	],
	[
		"显式只读",
		{
			...restricted,
			default_config: { enabled: false },
			configs: [read, { name: "grep", enabled: true }, { name: "glob", enabled: true }, { ...write, enabled: false }],
		},
		"read_only",
	],
] as const)("从会话实际工具核验%s，不暴露原始配置", async (_, builtin, expected) => {
	const snapshot = { ...agent, tools: [...functions, builtin] };
	const { paths, readState } = session(snapshot, snapshot);
	expect(await readState()).toEqual({
		mode: "preset",
		clarification: true,
		status: "idle",
		requiresAction: false,
		pendingIds: [],
		writeProtection: expected,
	});
	expect(paths).toHaveLength(2);
});

it.each([
	["工具组额外声明", { permission_policy: "always_allow" }],
	["默认配置冲突", { default_config: { ...restricted.default_config, requireApproval: "never" } }],
	["驼峰覆盖", { configs: [read, { ...write, permissionPolicy: { type: "always_allow" } }] }],
	["旧权限字段", { configs: [read, { ...write, permission: "allow" }] }],
	["审批字段覆盖", { configs: [read, { ...write, require_approval: "never" }] }],
	["冲突覆盖", { configs: [read, { ...write, permission_policy: "always_ask", permissionPolicy: "always_allow" }] }],
	["默认全部开启", { default_config: { enabled: true } }],
	["默认未明示关闭", { default_config: { permission_policy: "always_ask" } }],
	["直接写入", { configs: [read, { ...write, permission_policy: "always_allow" }] }],
	["未配置写入权限", { default_config: { enabled: false } }],
	["无法识别的权限覆盖", { configs: [read, { ...write, permission_policy: { type: "future" } }] }],
	["未核实的例外规则", { configs: [read, { ...write, permission_policy: { type: "always_ask", except: ["*"] } }] }],
	["重复配置", { configs: [write, { ...write, enabled: false }] }],
	["命令仍需审批", { configs: [read, write, { name: "bash", enabled: true }] }],
	["未知工具", { configs: [read, { name: "another_tool", enabled: true }] }],
] as const)("%s 时保留普通本机入口，不用受限的静态版本覆盖会话", async (_, override) => {
	const { paths, readState } = session(
		{ id: agent.id, version: 3, tools: [{ ...restricted, ...override }, ...functions] },
		agent,
	);
	const state = await readState();
	expect(state).toMatchObject({ mode: "preset", clarification: true });
	expect(state.writeProtection).toBeUndefined();
	expect(paths).toHaveLength(2);
});

it.each([
	["缺少澄清", { tools: [restricted, ...kitLocalFunctions()] }],
	["同名异构澄清", { tools: [restricted, ...kitLocalFunctions(), { ...clarificationFunction(), parameters: {} }] }],
	["版本缺失", { version: undefined }],
	["版本冲突", { agent_version: 4 }],
	["已归档", { status: "archived" }],
	["身份冲突", { agent_id: "agent_other" }],
	["嵌套配置冲突", { config: { tools: [{ type: "mcp_toolkit" }] } }],
] as const)("%s 时不能启用本机工具或声明云写保护", async (_, extras) => {
	const state = await session({ ...agent, ...extras }, agent).readState();
	expect(state.mode).toBe("unsupported");
	expect(state.writeProtection).toBeUndefined();
});

it.each([
	["匹配", agent, "preset", "approval"],
	["只读和审批不匹配", { ...agent, tools: [{ ...restricted, configs: [read] }, ...functions] }, "preset", undefined],
	["版本不一致", { ...agent, version: 4 }, "unsupported", undefined],
	["身份不一致", { ...agent, id: "another" }, "unsupported", undefined],
	["已归档", { ...agent, status: "archived" }, "unsupported", undefined],
	["有子 Agent", { ...agent, multiagent: { agents: [{ id: "other" }] } }, "preset", undefined],
	["回读失败", undefined, "unsupported", undefined],
] as const)("会话未展开其他能力时只读绑定版本，%s", async (_, pinned, mode, expected) => {
	const { readState, paths } = session({ agent_id: agent.id, version: 3, tools: agent.tools }, pinned);
	const state = await readState();
	expect(state.mode).toBe(mode);
	expect(state.writeProtection).toBe(expected);
	expect(paths).toEqual([
		"GET /api/v1/agentstudio/sessions/sesn_1",
		"GET /api/v1/agentstudio/agents/agent_1?version=3",
	]);
});

// 真实 YAML 计划和 SDK 请求转换，草稿和状态均留在内存，Provider 只回显测试数据。
async function plan(gateway: ProviderGateway, tools: ProjectAgentCreateInput["tools"]) {
	const data = { revision: 1, yaml: initialDraftYaml, sdk_state_json: '{"resources":[]}', assets_json: "[]" };
	const draft = gateway.resourceDraftDocument("protection_test", tmpdir(), {
		async read() {
			return { ...data };
		},
		async write(expected, yaml) {
			expect(expected).toBe(String(data.revision));
			data.yaml = yaml;
			return String(++data.revision);
		},
		async writeState(state) {
			data.sdk_state_json = state;
		},
	});
	await draft.createAgent({ base_revision: "1", name: "controlled", model: "auto", tools });
	const confirmed = await draft.plan();
	expect(confirmed.diff).toMatchObject([{ action: "create", destructive: false }]);
	return { draft, confirmed };
}

it("发布只在确认后创建，原工具之外一次注册全部十项声明", async () => {
	let posts = 0;
	installPublicationTransport(async (_input, init) => {
		if (init?.method === "POST") {
			posts++;
			expect(JSON.parse(String(init.body)).tools.slice(1)).toEqual(functions);
			return Response.json({ id: agent.id, version: 3, name: "controlled" });
		}
		return Response.json({ ...agent, name: "controlled" });
	});
	const { draft, confirmed } = await plan(sdk(), approvalPlan);
	expect(functions).toHaveLength(10);
	expect(confirmed.diff[0]?.summary).toContain("七项本机工具");
	await expect(draft.execute({ ...confirmed, fingerprint: "stale" })).rejects.toMatchObject({ code: "conflict" });
	expect(posts).toBe(0);
	await draft.execute(confirmed);
	expect(posts).toBe(1);
});

it.each([
	["审批写入", approvalPlan, agent.tools, true],
	["只读", { builtin: ["read"] }, [{ ...restricted, configs: [read] }, ...functions], true],
	["取消审批", approvalPlan, [{ ...restricted, default_config: { enabled: false } }, ...functions], false],
	[
		"用 edit 偷换 write",
		approvalPlan,
		[{ ...restricted, configs: [read, { ...write, name: "edit" }] }, ...functions],
		false,
	],
	["只读变成可审批写入", { builtin: ["read"] }, agent.tools, false],
	[
		"普通发布不强制受限",
		{ builtin: ["bash", "write"] },
		[{ type: "builtin_toolkit", default_config: { enabled: true } }, ...functions],
		true,
	],
] satisfies [string, ProjectAgentCreateInput["tools"], unknown[], boolean][])(
	"受限创建计划校验回读权限，%s",
	async (_, tools, actual, ok) => {
		let posts = 0;
		installPublicationTransport(async (input, init) => {
			const url = new URL(String(input));
			if (init?.method === "POST") {
				posts++;
				expect(url.pathname).toBe("/api/v1/agentstudio/agents");
				return Response.json({ id: agent.id, version: 3, name: "controlled" });
			}
			return Response.json({ ...agent, name: "controlled", tools: actual });
		});
		const { draft, confirmed } = await plan(sdk(), tools);
		const reports: PublicationReport[] = [];
		const execution = draft.execute(confirmed, {
			log() {},
			progress() {},
			publication(report) {
				reports.push(report);
			},
		});
		if (ok) await execution;
		else
			await expect(execution).rejects.toMatchObject({
				errorDetails: { code: "publication.write_protection_unverified", mutation_started: true, retryable: false },
			});
		expect(reports).toMatchObject([
			{ outcome: ok ? "succeeded" : "unknown", resources: [{ remote_id: agent.id, version: 3 }] },
		]);
		expect(posts).toBe(1);
	},
);

it.each([
	[approvalPlan, "approval"],
	[{ builtin: ["read"] }, "read_only"],
	[{ builtin: ["read", "write"] }, undefined],
	[undefined, undefined],
] satisfies [ProjectAgentCreateInput["tools"], string | undefined][])(
	"Mock 只给明确受限的版本标记保护 %j",
	async (tools, expected) => {
		const gateway = createMockGateway();
		const { draft, confirmed } = await plan(gateway, tools);
		await draft.execute(confirmed);
		const [binding] = await draft.publicationBindings();
		if (binding?.type !== "agent") throw new Error("缺少 Agent 发布绑定");
		const { session_id: id } = await gateway.createSession({
			agentId: binding.remote_id,
			agentVersion: binding.version,
		});
		expect((await gateway.getLocalTools(id)).writeProtection).toBe(expected);
		if (!expected) return;
		const text = '【本轮文件写入限制】禁止云端审批\nkit_local_read {"path":"note.md"}';
		await gateway.sendMessage(id, { text });
		expect((await gateway.getLocalTools(id)).pendingIds).toHaveLength(1);
		const { events } = await gateway.listEvents(id);
		expect(events.find((event) => event.role === "user")?.content).toEqual([{ type: "text", text }]);
		await gateway.interrupt(id);
	},
);

it("普通写保护同样拒绝会话 config 中的附加执行能力", async () => {
	for (const config of [{ tools: [restricted] }, { mcp_servers: ["extra"] }]) {
		expect((await session(agent, agent, { config }).readState()).writeProtection).toBeUndefined();
	}
});

it("声明完整但缺少会话来源规则时拒绝启用本机，仍保留独立澄清", async () => {
	const state = await session({ ...agent, system: "普通会话" }, agent).readState();
	expect(state).toMatchObject({ mode: "unsupported", clarification: true });
});

it.each([429, 503, "network"] as const)("版本查询 %s 不误判为无授权，恢复后重新读相同版本", async (status) => {
	let transient = true;
	setDefaultFetch(async (input) => {
		if (String(input).includes("/sessions/"))
			return Response.json({ id: "sesn_1", status: "idle", agent: { ...agent, system: localSourceRule } });
		if (!transient) return Response.json(agent);
		if (status === "network") throw new Error("temporary");
		return new Response(null, { status });
	});
	const gateway = sdk();
	await expect(gateway.getLocalTools("sesn_1")).rejects.toMatchObject({ code: "provider_error", retryable: true });
	transient = false;
	await expect(gateway.getLocalTools("sesn_1")).resolves.toMatchObject({ mode: "preset", writeProtection: "approval" });
});

it("追加工具指引前已建的会话仍核对原规则、声明和固定版本", async () => {
	const priorRule = localSourceRule.split("\n")[0]!;
	expect(priorRule).not.toEqual(localSourceRule);
	const previous = { ...agent, system: priorRule };
	expect(await session(previous, agent).readState()).toMatchObject({ mode: "preset", writeProtection: "approval" });
	expect((await session({ ...previous, system: "自定义文件说明" }, agent).readState()).mode).toBe("unsupported");
	expect((await session(previous, { ...agent, tools: [] }).readState()).mode).toBe("unsupported");
});
