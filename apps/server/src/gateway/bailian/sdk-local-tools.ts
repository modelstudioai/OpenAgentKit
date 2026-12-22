import { isDeepStrictEqual } from "node:util";
import {
	isKitLocalToolPair,
	KitError,
	type LocalToolDefinition,
	LocalToolDefinitionSchema,
} from "@openagentkit/sdk/protocol";
import {
	ApiError,
	getRemoteAgent,
	getSession,
	type ProjectRuntimeContext,
	type SessionUpdateInput,
	sendRemoteSessionEvents,
	updateRemoteSession,
} from "@openagentpack/sdk";
import { withSendRejection } from "../shared/send-error.ts";
import type { GatewayLocalTools, ProviderGateway } from "../types.ts";

type RecordValue = Record<string, unknown>;
const record = (value: unknown): value is RecordValue => !!value && typeof value === "object" && !Array.isArray(value);
const isLocal = (tool: unknown) =>
	record(tool) && tool.type === "function" && typeof tool.name === "string" && tool.name.startsWith("kit_local_");
const presetNames = ["kit_local_catalog", "kit_local_call"];

function definitions(source: RecordValue[]) {
	const local = source.filter(isLocal);
	const names = new Set(local.map((tool) => tool.name));
	const preset = presetNames.every((name) => names.has(name));
	if (names.size !== local.length || (!preset && presetNames.some((name) => names.has(name))))
		throw new KitError("conflict", "本地工具名称重复或预置 Function 不完整，请检查智能体配置");
	const tools: LocalToolDefinition[] = [];
	if (preset) {
		if (!isKitLocalToolPair(local)) throw new KitError("conflict", "本地工具入口不匹配，请核对智能体版本");
		return { mode: "preset" as const, tools };
	}
	for (const tool of local) {
		const result = LocalToolDefinitionSchema.safeParse(tool);
		if (!result.success) throw new KitError("conflict", "本地工具名称与已有 Function 冲突");
		tools.push(result.data);
	}
	return { tools };
}

function snapshot(raw: unknown) {
	if (!record(raw) || typeof raw.status !== "string") throw new KitError("provider_error", "会话状态无效");
	const agent = record(raw.agent) ? raw.agent : {};
	// 未展开的工具列表在普通会话只读时视为未配置。不能拿空清单覆盖原有配置。
	const source: unknown = agent.tools;
	const tools = Array.isArray(source) && source.every(record) ? source : undefined;
	const reason = record(raw.stop_reason) ? raw.stop_reason : undefined;
	const pending = reason?.pending_function_call_ids;
	const state: GatewayLocalTools = {
		status: raw.status,
		requiresAction: reason?.type === "requires_action",
		pendingIds: Array.isArray(pending) ? pending.filter((id): id is string => typeof id === "string" && !!id) : [],
		...definitions(tools ?? []),
	};
	return { state, source: tools, agent };
}

function unsupportedOverride(error: unknown): boolean {
	if (!(error instanceof ApiError) || error.statusCode !== 400) return false;
	try {
		const body = JSON.parse(error.responseBody);
		const problem = body.error ?? body;
		return problem.code === "invalid_parameter" && /agent\.tools\b.*not supported/i.test(problem.message);
	} catch {
		return false;
	}
}

export function createSdkLocalToolGateway(
	context: () => Promise<ProjectRuntimeContext>,
	secret: string,
): Pick<ProviderGateway, "getLocalTools" | "updateLocalTools" | "sendFunctionOutput"> {
	async function read(sessionId: string) {
		try {
			const detail = await getSession(await context(), sessionId);
			if (detail.id !== sessionId) throw new KitError("provider_error", "工具快照与会话不匹配");
			const result = snapshot(detail.attributes);
			if (secret && JSON.stringify(result.state).includes(secret))
				throw new KitError("provider_error", "会话工具快照包含敏感内容");
			return result;
		} catch (error) {
			if (error instanceof KitError) throw error;
			if (ApiError.isNotFound(error)) throw new KitError("not_found", "会话不存在");
			throw new KitError("provider_error", "无法核验会话的本地工具状态");
		}
	}

	// 快照中与源 Agent 同名的预置函数不属于 Kit，不能误删或覆盖。
	async function checkOriginal(agent: RecordValue) {
		if (typeof agent.id !== "string" || !/^[\w-]+$/.test(agent.id) || typeof agent.version !== "number")
			throw new KitError("conflict", "无法核验原智能体版本");
		const original = await getRemoteAgent(await context(), agent.id, { version: agent.version }).catch(() => {
			throw new KitError("provider_error", "无法核验原智能体工具");
		});
		const tools = original.tools ?? [];
		if (original.id !== agent.id || original.version !== agent.version || !Array.isArray(tools) || tools.some(isLocal))
			throw new KitError("conflict", "无法安全覆盖原智能体的本地工具");
	}

	async function replace(id: string, tools: RecordValue[]) {
		// SDK 0.11 的公开 updateRemoteSession 原样传递补丁，类型声明仅包含 title 和 metadata。
		const patch: SessionUpdateInput & { agent: { tools: RecordValue[] } } = { agent: { tools } };
		try {
			await updateRemoteSession(await context(), id, patch, { provider: "bailian" });
		} catch (error) {
			if (unsupportedOverride(error))
				throw new KitError("provider_error", "当前会话不支持添加本地工具。请使用由新版 Kit 发布的智能体开启新会话。", {
					messageKey: "serverErrors.localToolsUnsupported",
				});
			if (error instanceof ApiError && [400, 401, 403, 404, 409, 422, 429].includes(error.statusCode))
				throw new KitError("provider_error", "Provider 已拒绝会话工具变更");
			// 写入结果不明时仅回读，不重发更新。
		}
	}

	return {
		async getLocalTools(id) {
			return (await read(id)).state;
		},
		async updateLocalTools(id, tools, authorize) {
			const { state, source, agent } = await read(id);
			if (state.mode || state.status !== "idle" || state.requiresAction || state.pendingIds.length)
				throw new KitError("conflict", "当前会话不能变更本地工具");
			if (!source) throw new KitError("conflict", "会话缺少完整工具快照，无法启用本地工具");
			if (isDeepStrictEqual(state.tools, tools)) return;
			if (state.tools.length) await checkOriginal(agent);
			const untouched = source.filter((tool) => !isLocal(tool));
			await authorize();
			await replace(id, [...untouched, ...tools]);
			const after = await read(id);
			if (
				!isDeepStrictEqual(after.state.tools, tools) ||
				!isDeepStrictEqual(
					after.source?.filter((t) => !isLocal(t)),
					untouched,
				)
			)
				throw new KitError("provider_error", "会话工具变更结果未确认，请重新核对");
		},
		async sendFunctionOutput(id, { call_id, session_thread_id, is_error, output }) {
			const result = await withSendRejection(async () =>
				sendRemoteSessionEvents(
					await context(),
					id,
					[
						{
							type: "function_call_output",
							role: "tool",
							is_error,
							...(session_thread_id ? { session_thread_id } : {}),
							content: [{ type: "data", data: { call_id, output } }],
						},
					],
					{ provider: "bailian" },
				),
			);
			return { event_ids: result.event_ids ?? [] };
		},
	};
}
