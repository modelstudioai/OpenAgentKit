import { isDeepStrictEqual } from "node:util";
import {
	clarificationFunctionName,
	isClarificationFunction,
	isCurrentClarificationFunction,
	isKitLocalToolSet,
	KitError,
	kitLocalFunctions,
} from "@openagentkit/sdk/protocol";
import { ApiError, getRemoteAgent, type ProjectRuntimeContext } from "@openagentpack/sdk";
import { type BuiltinPermission, hasOtherExecutors, protectedTools } from "../shared/write-protection.ts";
import type { GatewayLocalTools } from "../types.ts";

const record = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

const sourceRule =
	"先判断文件来源。本机项目和云端上传目录各自独立。只给文件名、位置没有确定时，第一步用 kit_ask_user 询问要哪份，答复前不要列目录、搜索或读任何一端。明确指定时只操作该端，明确对比两端时分别读取。只处理用户提供的文字时不调用文件工具。";

// 会话级工具说明不改已发布的 Function。保留原来源规则，已有会话仍按原版本和实际声明核验。
const fileActionRule =
	"先区分来源和目标。被否定的位置不能写入。用 A 更新 B、向 B 写入 A 都只写 B。" +
	"本机用 kit_local_read(path) 读取，kit_local_write 或 kit_local_edit 的 path 指向本机目标；云端 write 或 edit 的 file_path 指向云端目标。" +
	"遵守本轮限制，不用命令代替写入。方向冲突或多个交付目标先用 kit_ask_user 确认。";
const priorRule = `${sourceRule}\n${fileActionRule}`;
const targetRule =
	"按用户要求的交付位置选择工具，标题、正文和文件名里提到的本机或云端不代表交付位置。保留完整文件名和空格。" +
	"读本机项目后保存到这里或项目根目录，沿用该项目。查询修改记录只读。写前检查文件是否存在用 list 或 glob，成功后不要重复写。";
export const localSourceRule = `${priorRule}\n${targetRule}`;

// 当前九项本机入口、澄清工具，外加唯一的一组受限云端内置工具。
const protectedToolCount = kitLocalFunctions().length + 2;

/** 旧澄清待办仍可回答。只有十项最新声明都完整，才允许启用本机工具。 */
export function kitFunctions(tools: unknown) {
	const list = Array.isArray(tools) ? tools : [];
	const local = list.filter(
		(tool) => record(tool) && typeof tool.name === "string" && tool.name.startsWith("kit_local_"),
	);
	const questions = list.filter((tool) => record(tool) && tool.name === clarificationFunctionName);
	return {
		preset:
			list.every(record) &&
			questions.length === 1 &&
			isCurrentClarificationFunction(questions[0]) &&
			isKitLocalToolSet(local),
		clarification: questions.length === 1 && isClarificationFunction(questions[0]),
	};
}

// 仅按百炼明确的 permission_policy 宣称保护。其他拼写和冲突不能静默继承审批。
function ambiguousPolicy(item: Record<string, unknown>) {
	return [
		"permissionPolicy",
		"permission",
		"require_approval",
		"requireApproval",
		"permissions",
		"default_permission",
	].some((k) => Object.hasOwn(item, k));
}

function permission(value: unknown, inherited: BuiltinPermission): BuiltinPermission | undefined {
	// MA 未覆盖的单项可以明确回显 null。未知策略不能按默认值放行。
	if (value == null) return inherited;
	if (record(value) && Object.keys(value).some((key) => key !== "type")) return;
	const type = record(value) ? value.type : value;
	if (type === "always_ask") return "ask";
	if (type === "always_allow") return "allow";
}

function builtinProtection(items: unknown[], inherited: BuiltinPermission) {
	const seen = new Set<string>();
	const effective = new Map<string, BuiltinPermission>();
	for (const item of items) {
		if (!record(item) || ambiguousPolicy(item) || typeof item.name !== "string" || seen.has(item.name)) return;
		seen.add(item.name);
		if (item.enabled === false) continue;
		if (item.enabled !== undefined && item.enabled !== true) return;
		const policy = permission(item.permission_policy, inherited);
		if (!policy) return;
		effective.set(item.name, policy);
	}
	return protectedTools(effective);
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

/** 调用方已核实全部 Kit Function。其余入口必须只有一个默认关闭的内置工具组。 */
function remoteProtection(agent: Record<string, unknown>, tools: unknown) {
	if (
		!Array.isArray(tools) ||
		tools.length !== protectedToolCount ||
		!tools.every(record) ||
		!isolatedAgent(agent, tools)
	)
		return;
	const builtin = tools.find((tool) => tool.type === "builtin_toolkit");
	if (
		!builtin ||
		builtin.mcp_server_name != null ||
		builtin.permission_policy != null ||
		ambiguousPolicy(builtin) ||
		Object.hasOwn(builtin, "defaultConfig") ||
		!record(builtin.default_config) ||
		ambiguousPolicy(builtin.default_config) ||
		builtin.default_config.enabled !== false ||
		!Array.isArray(builtin.configs)
	)
		return;
	const inherited = permission(builtin.default_config.permission_policy, "allow");
	if (inherited) return builtinProtection(builtin.configs, inherited);
}

function validId(id: unknown): id is string {
	return typeof id === "string" && /^[\w-]+$/.test(id);
}

function validVersion(version: unknown): version is number {
	return typeof version === "number" && Number.isSafeInteger(version) && version > 0;
}

async function readVersion(context: ProjectRuntimeContext, id: string, version?: number) {
	if (!validId(id) || (version !== undefined && !validVersion(version))) return;
	const pinned = await getRemoteAgent(context, id, { version }).catch((error: unknown) => {
		// 拒绝访问或版本消失应停止授权。暂不可读时仍禁止执行，但不能把有效绑定判成旧版。
		if (ApiError.isNotFound(error) || (error instanceof ApiError && [401, 403, 410].includes(error.statusCode))) return;
		const retryable = !(error instanceof ApiError) || error.statusCode >= 500 || [408, 429].includes(error.statusCode);
		throw new KitError("provider_error", "暂时无法核实智能体版本，请稍后重查", { retryable });
	});
	if (
		!pinned?.attributes ||
		pinned.id !== id ||
		!validVersion(pinned.version) ||
		(version !== undefined && pinned.version !== version) ||
		pinned.archived_at ||
		pinned.attributes.status === "archived"
	)
		return;
	return { version: pinned.version, system: pinned.system, attributes: pinned.attributes, tools: pinned.tools };
}

async function managedVersion(context: ProjectRuntimeContext, id: string, version?: number) {
	const pinned = await readVersion(context, id, version);
	if (!pinned) return;
	const { attributes } = pinned;
	const config = record(attributes.config) ? attributes.config : {};
	const tools = pinned.tools ?? config.tools;
	if (!kitFunctions(tools).preset || !consistentSnapshot(attributes, tools)) return;
	const original = pinned.system ?? attributes.system ?? config.system ?? config.instructions;
	return { version: pinned.version, original, attributes, tools };
}

export async function verifiedKitAgent(context: ProjectRuntimeContext, id?: string, version?: number) {
	if (!validId(id) || !validVersion(version)) return;
	const pinned = await managedVersion(context, id, version);
	if (pinned) return { protectedTools: remoteProtection(pinned.attributes, pinned.tools) };
}

/** 只在建会话时补充来源规则，不改变 Agent，也不提交整组 tools。 */
export async function localSessionOverride(context: ProjectRuntimeContext, id: string, version?: number) {
	// 在创建之前暴露暂时性读取失败，避免用户得到永久缺失来源规则的会话。
	const pinned = await managedVersion(context, id, version);
	// SDK 返回原文，可以包含字面量 [redacted]。缺少原文时保留普通引用，不覆盖指令。
	if (!pinned || typeof pinned.original !== "string") return;
	const original = pinned.original;
	const suffix = [localSourceRule, priorRule, sourceRule].find((rule) => original.endsWith(rule));
	const system = suffix ? original + localSourceRule.slice(suffix.length) : `${original}\n${localSourceRule}`;
	return { type: "agent_with_overrides" as const, id, version: pinned.version, system };
}

// 某些快照同时提供顶层和历史 config 工具。不能用一个完整声明覆盖另一层不匹配的入口。
function consistentSnapshot(layer: Record<string, unknown>, tools: unknown) {
	const config = layer.config;
	const agrees = (value: unknown) => value == null || value === tools || kitFunctions(value).preset;
	return (
		!layer.archived_at &&
		layer.status !== "archived" &&
		agrees(layer.tools) &&
		(config == null || (record(config) && agrees(config.tools)))
	);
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

/** 本机入口与写入保护共用一次固定版本核验。额外云工具仅使写入保护不可用。 */
export async function verifiedKitSession(
	context: ProjectRuntimeContext,
	raw: Record<string, unknown>,
): Promise<Pick<GatewayLocalTools, "mode" | "clarification" | "writeProtection">> {
	const agent = raw.agent;
	if (!record(agent)) return { mode: "unsupported" };
	const { preset, clarification } = kitFunctions(agent.tools);
	const unsupported = { mode: "unsupported" as const, ...(clarification && { clarification: true }) };
	if (
		!preset ||
		typeof agent.system !== "string" ||
		(!agent.system.endsWith(localSourceRule) &&
			!agent.system.endsWith(priorRule) &&
			!agent.system.endsWith(sourceRule)) ||
		!consistentSnapshot(agent, agent.tools) ||
		!consistentSnapshot(raw, agent.tools)
	)
		return unsupported;
	const identity = versionIdentity(raw, agent);
	if (!identity) return unsupported;
	const pinned = await verifiedKitAgent(context, identity.id, identity.version);
	if (!pinned) return unsupported;
	const current = isolatedAgent(raw, agent.tools) ? remoteProtection(agent, agent.tools) : undefined;
	return {
		mode: "preset",
		clarification: true,
		...(current && isDeepStrictEqual(current, pinned.protectedTools) && { writeProtection: current.writeProtection }),
	};
}
