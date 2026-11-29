import { createSseStream } from "@openagentkit/sdk/stream";
import * as z from "zod";
import {
	type AgentsApi,
	type FunctionAction,
	type RemoteSession,
	type ToolResult,
	UpstreamError,
} from "./managed-agents-api.js";
import { digest } from "./store.js";

const actionSchema = z.object({
	type: z.literal("function_call"),
	turn_id: z.string().min(1).max(256),
	call_id: z.string().min(1).max(256),
	name: z.string(),
	arguments: z.record(z.string(), z.unknown()),
});
const sessionSchema = z.object({
	id: z.string().startsWith("sess_"),
	status: z.enum(["idle", "in_progress", "requires_action", "failed"]),
	last_active_at: z.number().nullish(),
	required_actions: z.array(actionSchema).nullish(),
	agent: z.object({ tools: z.array(z.object({ type: z.string(), name: z.string().optional() })).nullish() }).nullish(),
});
const itemsSchema = z.object({
	data: z.array(z.record(z.string(), z.unknown())),
	has_more: z.boolean(),
	last_id: z.string().nullish(),
});

const textDelta = z.object({
	type: z.literal("agent.session.turn.output_text.delta"),
	item_id: z.string(),
	content_index: z.number().int().nonnegative().optional(),
	delta: z.string(),
});

function sessionEvent(data: string): Record<string, unknown> | undefined {
	if (!data || data === "[DONE]") return undefined;
	const event: unknown = JSON.parse(data);
	if (!event || typeof event !== "object" || !("type" in event)) return undefined;
	const delta = textDelta.safeParse(event);
	if (!delta.success) return event as Record<string, unknown>;
	return {
		type: "event_delta",
		event_id: delta.data.item_id,
		delta: { index: delta.data.content_index, content: { type: "text", text: delta.data.delta } },
	};
}

export function createOpenAiAgentsApi(config: {
	baseUrl: string;
	apiKey: string;
	model: string;
	instructions?: string;
}): AgentsApi {
	const url = new URL(config.baseUrl);
	const base = url.origin + url.pathname.replace(/\/+$/, "");
	if (
		!base.endsWith("/compatible-mode/v1") ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		(url.protocol !== "https:" &&
			!(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
	) {
		throw new Error("Expected an Agents API base URL ending in /compatible-mode/v1");
	}

	async function request(path: string, options: RequestInit = {}) {
		const headers = new Headers(options.headers);
		headers.set("authorization", `Bearer ${config.apiKey}`);
		headers.set("OpenAI-Beta", "agents=v1");
		if (options.body) headers.set("content-type", "application/json");
		const response = await fetch(base + path, {
			...options,
			headers,
			redirect: "error",
			signal: options.signal ?? AbortSignal.timeout(15_000),
		});
		if (!response.ok) {
			await response.body?.cancel();
			throw new UpstreamError(response.status);
		}
		return response;
	}

	async function snapshot(response: Response): Promise<RemoteSession> {
		const value = sessionSchema.safeParse(await response.json());
		if (!value.success) throw new UpstreamError(502);
		const data = value.data;
		return {
			id: data.id,
			status: data.status === "in_progress" ? "running" : data.status,
			revision: data.last_active_at?.toString(),
			actions: data.status === "requires_action" ? (data.required_actions ?? []) : [],
			functionNames: data.agent?.tools?.flatMap((tool) => (tool.type === "function" && tool.name ? [tool.name] : [])),
		};
	}

	const sessions = "/agents/sessions";
	const pathFor = (id: string) => `${sessions}/${encodeURIComponent(id)}`;
	const parts = (text: string) => [{ role: "user", content: [{ type: "input_text", text }] }];

	async function postEvent(id: string, event: object, key?: string) {
		const response = await request(`${pathFor(id)}/events`, {
			method: "POST",
			body: JSON.stringify({ events: [event] }),
			headers: key ? { "Idempotency-Key": key } : undefined,
		});
		await response.body?.cancel().catch(() => {});
	}

	return {
		kind: "agents-api",
		async create(_token, first) {
			if (!first) throw new Error("Agents API requires first input");
			return snapshot(
				await request(sessions, {
					method: "POST",
					body: JSON.stringify({
						agent: {
							model: config.model,
							instructions: config.instructions,
							tools: first.functions,
						},
						environment: { type: "none" },
						input: parts(first.text),
					}),
				}),
			);
		},
		get: async (id) => snapshot(await request(pathFor(id))),
		async items(id, query) {
			const params = new URLSearchParams({ order: "asc", limit: query.get("limit") ?? "50" });
			const cursor = query.get("page");
			if (cursor) params.set("after", cursor);
			const result = itemsSchema.safeParse(await (await request(`${pathFor(id)}/items?${params}`)).json());
			if (!result.success || (result.data.has_more && !result.data.last_id)) throw new UpstreamError(502);
			return { data: result.data.data, next_page: result.data.has_more ? result.data.last_id : null };
		},
		send: (id, text, commandId) =>
			postEvent(id, { type: "agent.session.input.message", input: parts(text) }, commandId),
		cancel: (id) => postEvent(id, { type: "agent.session.input.cancel" }),
		async submitToolResult(id: string, action: FunctionAction, result: ToolResult) {
			await postEvent(
				id,
				{
					type: "agent.session.input.tool_result",
					turn_id: action.turn_id,
					call_id: action.call_id,
					success: result.success,
					...(result.success ? { output: result.output ?? "" } : { error: result.error ?? "Tool failed" }),
				},
				digest(JSON.stringify([action.turn_id, action.call_id])),
			);
		},
		async *watch(id, signal, ready) {
			const response = await request(`${pathFor(id)}/events`, {
				headers: { accept: "text/event-stream" },
				signal,
			});
			if (!response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
				await response.body?.cancel();
				throw new UpstreamError(502);
			}
			const frames = createSseStream(response.body, { signal, flushOnEnd: false, maxFrameChars: 1_000_000 });
			try {
				await ready();
				for await (const frame of frames) {
					const event = sessionEvent(frame.data);
					if (event) yield event;
				}
			} finally {
				await frames.return();
				await response.body.cancel().catch(() => {});
			}
		},
	};
}
