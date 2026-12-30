import { localAgentFunction } from "@openagentkit/device-sdk";
import { setDefaultFetch } from "@openagentpack/sdk";
import { afterEach, expect, it } from "vitest";
import { createSdkGateway } from "../src/module/gateways.ts";

import { SessionMutations } from "../src/service/shared/session/session-mutations.ts";

afterEach(() => setDefaultFetch(undefined));

it("降权中断只在会话空闲时核对，核对期间阻止并发发题或删除，失败后释放", async () => {
	const mutations = new SessionMutations(async () => false);
	const conflict = { code: "conflict", retryable: true };
	const write = async () => 1;
	await mutations.run("s", async () => {
		await expect(mutations.run("s", write, "ifIdle")).rejects.toMatchObject(conflict);
	});
	const check = mutations.run(
		"s",
		async () => {
			await expect(mutations.run("s", write)).rejects.toMatchObject(conflict);
			await expect(mutations.exclusive("s", write)).rejects.toMatchObject(conflict);
			expect(await mutations.run("other", write)).toBe(1);
			throw Error("已换轮");
		},
		"ifIdle",
	);
	await expect(check).rejects.toThrow("已换轮");
	expect(await mutations.run("s", write)).toBe(1);
});

const sdk = () => createSdkGateway({ apiKey: "fixture", baseUrl: "https://provider.example.test/api/v1/agentstudio" });
const agent = {
	id: "agent_1",
	version: 3,
	mcp_servers: [],
	skills: [],
	multiagent: null,
	tools: [{ type: "builtin_toolkit" }],
};

function session(snapshot: unknown, pinned?: unknown, fields: Record<string, unknown> = {}) {
	setDefaultFetch(async (input) => {
		const url = new URL(String(input));
		if (url.pathname.endsWith("/sessions/sesn_1")) {
			return Response.json({
				id: "sesn_1",
				environment_id: "env_1",
				status: "idle",
				agent: snapshot,
				...fields,
			});
		}
		return pinned ? Response.json(pinned) : new Response(null, { status: 404 });
	});
	return { readState: () => sdk().getLocalTools("sesn_1") };
}

it("设备委派只能由独立会话的唯一同构声明触发，不继承页面授权", async () => {
	const tool = localAgentFunction();
	const candidate = { ...agent, tools: [tool] };
	expect(await session(candidate).readState()).toMatchObject({ deviceAgent: true, mode: "unsupported" });
	for (const invalid of [
		agent,
		{ ...candidate, skills: [{ name: "extra" }] },
		{ ...candidate, tools: [tool, tool] },
		{ ...candidate, tools: [{ ...tool, parameters: {} }] },
		{ ...candidate, tools: [{ ...tool, enabled: false }] },
	]) {
		expect((await session(invalid).readState()).deviceAgent).toBeUndefined();
	}
});

it("委派还须验证会话、嵌套声明和未展开的固定版本", async () => {
	const tools = [localAgentFunction()];
	const device = { ...agent, tools };
	for (const extra of [
		{ skills: ["extra"] },
		{ tools: agent.tools },
		{ config: { mcp_servers: ["extra"] } },
		{ agent_version: 4 },
	]) {
		expect((await session(device, device, extra).readState()).deviceAgent).toBeUndefined();
	}
	for (const config of [{ mcp_servers: ["extra"] }, { tools: agent.tools }, { skills: ["extra"] }]) {
		expect((await session({ ...device, config }, device).readState()).deviceAgent).toBeUndefined();
	}
	const partial = { id: agent.id, version: agent.version, tools };
	expect((await session(partial, device).readState()).deviceAgent).toBe(true);
	for (const other of [undefined, agent, { ...device, version: 5 }, { ...device, config: { sub_agents: ["x"] } }]) {
		expect((await session(partial, other).readState()).deviceAgent).toBeUndefined();
	}
});

it("固定版本暂时不可读时保留待核验状态，恢复后才可授权", async () => {
	const tools = [localAgentFunction()];
	const partial = { id: agent.id, version: agent.version, tools };
	let offline = true;
	setDefaultFetch(async (input) => {
		if (String(input).includes("/sessions/")) return Response.json({ id: "sesn_1", status: "idle", agent: partial });
		return offline ? new Response(null, { status: 503 }) : Response.json({ ...agent, tools });
	});
	const gateway = sdk();
	await expect(gateway.getLocalTools("sesn_1")).rejects.toMatchObject({ code: "provider_error", retryable: true });
	offline = false;
	expect((await gateway.getLocalTools("sesn_1")).deviceAgent).toBe(true);
});
