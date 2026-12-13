import { Inject, Injectable } from "@nestjs/common";
import {
	KitError,
	type McpAppResource,
	type McpAppToolInput,
	McpAppToolResultSchema,
	mcpToolCallOf,
} from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "../../config.ts";
import { parseMcpAppEventResult, readMcpAppHtml, withMcpAppClient } from "../../gateway/shared/mcp-app-client.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";
import { SessionHistoryService } from "../shared/session/session-history.ts";
import { KitSessionService } from "./kit-sessions.ts";
import { McpTrainingService } from "./mcp-training.ts";

function decode(value: unknown): unknown {
	if (typeof value !== "string") return value;
	try {
		return JSON.parse(value) as unknown;
	} catch {
		return undefined;
	}
}

@Injectable()
export class McpAppsService {
	constructor(
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
		@Inject(KitSessionService) private readonly sessions: KitSessionService,
		@Inject(SessionHistoryService) private readonly history: SessionHistoryService,
		@Inject(McpTrainingService) private readonly training: McpTrainingService,
	) {}

	private async binding(subject: string, sessionId: string, callId: string, signal: AbortSignal) {
		const missing = () => new KitError("not_found", "MCP App 不可用");
		const bindings = this.config.mcpApps ?? (this.config.mcpApp ? [this.config.mcpApp] : []);
		if (!bindings.length) throw missing();
		const row = await this.sessions.requireSession(subject, sessionId);
		const candidates = bindings.filter((binding) => binding.agentId === row.remote_agent_id);
		if (!candidates.length) throw missing();
		if (row.access.permission !== "use") throw new KitError("forbidden", "该会话仅可查看历史");
		const events = await this.history.readSessionHistory(sessionId, signal);
		const invoked = events
			.filter((event) => event.type === "mcp_call")
			.map(mcpToolCallOf)
			.find((call) => call?.callId === callId);
		const config = candidates.find(
			(binding) =>
				binding.serverId === invoked?.serverId &&
				(binding.launchTool
					? binding.launchTool === invoked?.name
					: Boolean(invoked && binding.tools.has(invoked.name))),
		);
		if (!config || !invoked) throw missing();
		const completed = events
			.filter((event) => event.type === "mcp_call_output" && !event.is_error)
			.map(mcpToolCallOf)
			.find(
				(call) =>
					call?.callId === callId &&
					call.name === invoked.name &&
					(!call.serverId || call.serverId === config.serverId) &&
					call.data?.is_error !== true,
			);
		if (!completed) throw missing();
		return { config, invoked, completed };
	}

	async resource(
		subject: string,
		sessionId: string,
		callId: string,
		requestSignal: AbortSignal,
	): Promise<McpAppResource> {
		const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(12_000)]);
		const { config, invoked, completed } = await this.binding(subject, sessionId, callId, signal);
		const result = parseMcpAppEventResult(decode(completed.data?.output));
		if (!result || result.isError) throw new KitError("not_found", "MCP App 没有可用的工具结果");
		const argumentsValue = decode(invoked.data?.arguments);
		const input =
			argumentsValue && typeof argumentsValue === "object" && !Array.isArray(argumentsValue)
				? (argumentsValue as Record<string, unknown>)
				: {};
		const resource = await withMcpAppClient(config, signal, (client) => readMcpAppHtml(client, invoked.name, signal));
		return {
			...resource,
			input,
			result: McpAppToolResultSchema.parse(result),
			...(config.kind ? { kind: config.kind } : {}),
		};
	}

	async call(subject: string, sessionId: string, callId: string, input: McpAppToolInput, requestSignal: AbortSignal) {
		const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(12_000)]);
		const { config } = await this.binding(subject, sessionId, callId, signal);
		if (!config.tools.has(input.name)) throw new KitError("forbidden", "该工具未向 MCP App 开放");
		if (config.kind === "training") {
			const data = await this.training.handle(
				subject,
				JSON.stringify([sessionId, callId]),
				input.name,
				input.arguments ?? {},
				signal,
			);
			return McpAppToolResultSchema.parse({ content: [], structuredContent: data });
		}
		return withMcpAppClient(config, signal, async (client) => {
			const current = await this.sessions.requireSession(subject, sessionId);
			if (current.access.permission !== "use") throw new KitError("forbidden", "该会话仅可查看历史");
			signal.throwIfAborted();
			const result = await client.callTool(input, undefined, { signal });
			return McpAppToolResultSchema.parse(result);
		});
	}
}
