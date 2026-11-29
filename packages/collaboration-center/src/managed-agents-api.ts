import { createSseStream } from "@openagentkit/sdk/stream";
import * as z from "zod";

type JsonObject = Record<string, unknown>;

export interface ToolResult {
	success: boolean;
	output?: string;
	error?: string;
}

export class UpstreamError extends Error {
	constructor(readonly status: number) {
		super("Upstream Agents API request failed");
	}

	get rejected() {
		return [400, 401, 403, 404, 409, 422, 429].includes(this.status);
	}
}

const sessionSchema = z.object({
	id: z.string().startsWith("sesn_"),
	status: z.enum(["idle", "running", "terminated"]),
	stop_reason: z.object({ type: z.string() }).nullish(),
	updated_at: z.string().optional(),
});

export interface FunctionAction {
	turn_id: string;
	call_id: string;
	name: string;
	arguments: JsonObject;
}

export interface DeviceFunction {
	type: "function";
	name: string;
	description: string;
	parameters: JsonObject;
}

export type RemoteSession = {
	id: string;
	status: string;
	revision?: string;
	actions?: FunctionAction[];
	functionNames?: string[];
};

export interface AgentsApi {
	kind?: "agents-api";
	create(mcpToken?: string, first?: { text: string; functions: DeviceFunction[] }): Promise<RemoteSession>;
	submitToolResult?(id: string, action: FunctionAction, result: ToolResult): Promise<void>;
	get(id: string): Promise<RemoteSession>;
	items(id: string, query: URLSearchParams): Promise<unknown>;
	send(id: string, text: string, commandId?: string): Promise<void>;
	cancel(id: string): Promise<void>;
	watch(id: string, signal: AbortSignal, ready: () => Promise<void>): AsyncIterable<JsonObject>;
}

function pathFor(id: string) {
	if (!id.startsWith("sesn_")) throw new UpstreamError(404);
	return `/sessions/${encodeURIComponent(id)}`;
}

async function readSession(response: Response): Promise<RemoteSession> {
	const data = sessionSchema.safeParse(await response.json());
	if (!data.success) throw new UpstreamError(502);
	const { id, status, stop_reason, updated_at } = data.data;
	return { id, status: status === "idle" ? idleStatus(stop_reason?.type) : status, revision: updated_at };
}

function idleStatus(reason: string | undefined) {
	if (reason === "requires_action") return reason;
	return reason === "retries_exhausted" ? "failed" : "idle";
}

export function createAgentsApi(config: {
	baseUrl: string;
	apiKey: string;
	agentId: string;
	environmentId: string;
	instructions?: string;
	mcpServerName?: string;
}): AgentsApi {
	const url = new URL(config.baseUrl);
	const base = url.origin + url.pathname.replace(/\/+$/, "");
	if (!base.endsWith("/api/v1/agentstudio") || url.username || url.password || url.search || url.hash) {
		throw new Error("Expected a Managed Agents base URL ending in /api/v1/agentstudio");
	}
	if (!config.agentId.startsWith("agent_") || !config.environmentId.startsWith("env_")) {
		throw new Error("Expected a Managed Agent ID and Environment ID");
	}

	async function request(path: string, options: RequestInit = {}) {
		const headers = new Headers(options.headers);
		headers.set("authorization", `Bearer ${config.apiKey}`);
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
	async function postEvent(id: string, event: JsonObject) {
		const response = await request(`${pathFor(id)}/events`, {
			method: "POST",
			body: JSON.stringify({ input: [event] }),
		});
		await response.body?.cancel().catch(() => {});
	}

	return {
		async create(mcpToken) {
			const agent =
				config.instructions === undefined
					? { type: "agent", id: config.agentId }
					: { type: "agent_with_overrides", id: config.agentId, system: config.instructions };
			return readSession(
				await request("/sessions", {
					method: "POST",
					body: JSON.stringify({
						agent,
						environment_id: config.environmentId,
						...(mcpToken &&
							config.mcpServerName && {
								mcp_configs: [{ mcp_server_name: config.mcpServerName, headers: { "X-Collab-Session": mcpToken } }],
							}),
					}),
				}),
			);
		},
		get: async (id) => readSession(await request(pathFor(id))),
		async items(id, query) {
			const response = await request(`${pathFor(id)}/events?${query}`);
			const { data, next_page } = (await response.json()) as { data: unknown; next_page?: string | null };
			if (!Array.isArray(data)) throw new UpstreamError(502);
			return { data, next_page: next_page ?? null };
		},
		send: (id, text) => postEvent(id, { role: "user", type: "message", content: [{ type: "text", text }] }),
		cancel: (id) => postEvent(id, { role: "user", type: "interrupt" }),
		async *watch(id, signal, ready) {
			const response = await request(`${pathFor(id)}/events/stream?event_deltas%5B%5D=message`, {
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
					if (!frame.data || frame.data === "[DONE]") continue;
					const event: unknown = JSON.parse(frame.data);
					if (event && typeof event === "object" && "type" in event) yield event as JsonObject;
				}
			} finally {
				await frames.return();
				await response.body.cancel().catch(() => {});
			}
		},
	};
}
