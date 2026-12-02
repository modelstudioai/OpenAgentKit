import { createHash } from "node:crypto";
import type { LocalFileToolResult } from "@openagentkit/collaboration-sdk/node";
import type { AgentsFunctionCall, AgentsFunctionResult } from "../gateway/agents-chat.ts";

export function toolResultKey(sessionId: string, call: AgentsFunctionCall) {
	return createHash("sha256")
		.update(JSON.stringify([sessionId, call.turn_id, call.call_id]))
		.digest("hex");
}

export function providerResult(result: LocalFileToolResult, registeredMutation?: string): AgentsFunctionResult {
	// 旧环境可登记裸名。仅已确认由 Kit 执行的写回执携带规范工具名。
	const mutationTool =
		registeredMutation === "write" || registeredMutation === "edit"
			? `local_${registeredMutation}`
			: registeredMutation;
	if (!result.ok)
		return {
			success: false,
			error: `[${result.error.code}] ${mutationTool ? `${mutationTool}: ` : ""}${result.error.message}`,
		};
	// Agents 的历史 output item 没有 name；保留执行时的工具名以支持跨页及重连。
	if (mutationTool && typeof result.data === "object")
		return { success: true, output: JSON.stringify({ ...result.data, tool_name: mutationTool }) };
	return { success: true, output: typeof result.data === "string" ? result.data : JSON.stringify(result.data) };
}
