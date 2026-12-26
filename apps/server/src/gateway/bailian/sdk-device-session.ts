import { isDeepStrictEqual } from "node:util";
import { localAgentFunction } from "@openagentkit/device-sdk";
import { KitError } from "@openagentkit/sdk/protocol";
import { ApiError, getRemoteAgent, type ProjectRuntimeContext } from "@openagentpack/sdk";

const record = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

function hasOtherExecutors(layer: Record<string, unknown>) {
	return ["mcp_servers", "skills", "multiagent", "managed_tool_config", "sub_agents", "functions"].some((key) => {
		const value = layer[key];
		return value != null && !(Array.isArray(value) && value.length === 0);
	});
}

function isolatedLayer(layer: Record<string, unknown>, tools: unknown) {
	return !hasOtherExecutors(layer) && (layer.tools == null || isDeepStrictEqual(layer.tools, tools));
}

function isolatedAgent(agent: Record<string, unknown>, tools: unknown) {
	const config = agent.config;
	return (
		!agent.archived_at &&
		agent.status !== "archived" &&
		isolatedLayer(agent, tools) &&
		(config == null || (record(config) && isolatedLayer(config, tools)))
	);
}

function expanded(agent: Record<string, unknown>) {
	return ["mcp_servers", "skills", "multiagent"].every((key) => Object.hasOwn(agent, key));
}

/** 终端会话须只有一个同构的设备 Function。版本补查不能覆盖当前会话新增的执行途径。 */
export async function verifiedDeviceSession(context: ProjectRuntimeContext, raw: Record<string, unknown>) {
	const agent = raw.agent;
	if (!record(agent) || !Array.isArray(agent.tools) || agent.tools.length !== 1) return false;
	const [tool] = agent.tools;
	const expected = localAgentFunction();
	if (
		!record(tool) ||
		tool.type !== "function" ||
		tool.name !== expected.name ||
		!isDeepStrictEqual(tool.parameters, expected.parameters) ||
		(tool.enabled !== undefined && tool.enabled !== true)
	)
		return false;
	const identity = versionIdentity(raw, agent);
	if (!identity || !isolatedAgent(raw, agent.tools) || !isolatedAgent(agent, agent.tools)) return false;
	if (expanded(agent)) return true;
	const pinned = await readVersion(context, identity.id, identity.version);
	if (!pinned) return false;
	const attrs = pinned.attributes;
	const tools = pinned.tools ?? (record(attrs.config) ? attrs.config.tools : undefined);
	return isDeepStrictEqual(tools, agent.tools) && isolatedAgent(attrs, tools);
}

function validId(id: unknown): id is string {
	return typeof id === "string" && /^[\w-]+$/.test(id);
}

function validVersion(version: unknown): version is number {
	return typeof version === "number" && Number.isSafeInteger(version) && version > 0;
}

async function readVersion(context: ProjectRuntimeContext, id: string, version: number) {
	// 临时读取失败不代表设备权限已消失。发起方继续拒绝开工，调度器保留原轮并退避重查。
	const pinned = await getRemoteAgent(context, id, { version }).catch((error: unknown) => {
		if (!ApiError.isNotFound(error))
			throw new KitError("provider_error", "暂时无法核实设备委派版本，请稍后重查", { retryable: true });
		return undefined;
	});
	if (
		!pinned?.attributes ||
		pinned.id !== id ||
		!validVersion(pinned.version) ||
		pinned.version !== version ||
		pinned.archived_at ||
		pinned.attributes.status === "archived"
	)
		return;
	return { attributes: pinned.attributes, tools: pinned.tools };
}

function versionIdentity(raw: Record<string, unknown>, agent: Record<string, unknown>) {
	const id = agent.id ?? agent.agent_id;
	const version = agent.version ?? agent.agent_version ?? raw.agent_version;
	if (
		!validId(id) ||
		!validVersion(version) ||
		(agent.agent_id != null && agent.agent_id !== id) ||
		(raw.agent_id != null && raw.agent_id !== id) ||
		(agent.agent_version != null && agent.agent_version !== version) ||
		(raw.agent_version != null && raw.agent_version !== version)
	)
		return;
	return { id, version };
}
