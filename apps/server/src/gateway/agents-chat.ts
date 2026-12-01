import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { KitError, type LocalWorkspaceSelection, type SessionEvent } from "@openagentkit/sdk/protocol";
import { createSseStream } from "@openagentkit/sdk/stream";
import { z } from "zod";
import {
	agentsId,
	agentsTurnEnded,
	createAgentsEventProjection,
	parseAgentsItem,
	parseAgentsTurn,
	toAgentsItemEvent,
	toAgentsTurnEvent,
	upstreamProtocolError,
} from "./agents-chat-events.ts";
import {
	type AgentsSessionTools,
	explicitLocalToolRegistrations,
	localToolRegistrations,
	sessionToolOverride,
	workspaceInstructions,
} from "./agents-chat-tools.ts";
import { GatewaySendRejectedError, isSendRejection } from "./send-rejection.ts";
import type { AgentsSendWatermark, ProviderGateway } from "./types.ts";

export type { AgentsFunctionDefinition } from "./agents-chat-tools.ts";

type SessionGateway = Pick<
	ProviderGateway,
	"createSession" | "getSession" | "deleteSession" | "sendMessage" | "interrupt" | "listEvents" | "streamEvents"
>;

const requestTimeoutMs = 15_000;
const sessionPath = (id: string) => `/agents/sessions/${encodeURIComponent(id)}`;
const turnItemsPath = (id: string, turnId: string) => `${sessionPath(id)}/turns/${encodeURIComponent(turnId)}/items`;

const tokenCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional();
const sessionResponse = z.object({
	id: agentsId,
	status: z.enum(["idle", "in_progress", "requires_action", "failed"]),
	agent: z.unknown().optional(),
	environment: z.unknown().optional(),
	metadata: z.unknown().optional(),
	required_actions: z.array(z.unknown()).nullish(),
	usage: z
		.object({ input_tokens: tokenCount, output_tokens: tokenCount, total_tokens: tokenCount })
		.nullable()
		.optional(),
});
const functionCall = z.object({
	type: z.literal("function_call"),
	turn_id: agentsId,
	call_id: agentsId,
	name: agentsId,
	arguments: z.unknown(),
});
const toolSnapshot = z.object({ tools: z.array(z.unknown()) });
const functionName = z.object({ type: z.literal("function"), name: agentsId });
export type AgentsFunctionCall = z.infer<typeof functionCall>;
export type AgentsFunctionResult = { success: true; output: string } | { success: false; error: string };
const startedSessionResponse = sessionResponse.extend({
	metadata: z.object({ kit_start_id: z.string(), kit_local_tools: z.string().optional() }),
});
const startMarker = z.object({ metadata: z.object({ kit_start_id: z.string().optional() }).nullish() });
const agentResponse = z.object({
	id: agentsId,
	instructions: z.string().nullish(),
	tools: z.array(z.unknown()).nullable().optional(),
	multi_agent: z.object({ enabled: z.boolean() }).nullable().optional(),
});
const pageResponse = z.object({
	data: z.array(z.unknown()),
	has_more: z.boolean(),
	last_id: agentsId.nullable().optional(),
});
const cursorSchema = z
	.object({
		sessionId: agentsId,
		afterTurn: agentsId.optional(),
		turnId: agentsId.optional(),
		afterItem: agentsId.optional(),
		statusOnly: z.literal(true).optional(),
	})
	.refine((value) => (!value.afterItem && !value.statusOnly) || value.turnId !== undefined);
type Cursor = z.infer<typeof cursorSchema>;

function readCursor(token: string | undefined, sessionId: string): Cursor {
	if (!token) return { sessionId };
	try {
		if (token.length > 2500) throw new Error();
		const parsed = cursorSchema.parse(JSON.parse(Buffer.from(token, "base64url").toString("utf8")));
		if (parsed.sessionId !== sessionId) throw new Error();
		return parsed;
	} catch {
		throw new KitError("invalid_request", "Agents 会话历史游标无效，请重新加载");
	}
}

function nextCursor(cursor: Cursor): string {
	return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function pagePath(path: string, order: "asc" | "desc", limit: number, after?: string | null) {
	const params = new URLSearchParams({ order, limit: String(limit) });
	if (after) params.set("after", after);
	return `${path}?${params}`;
}

class AgentsHttpError extends KitError {
	constructor(readonly httpStatus: number) {
		super(httpStatus === 404 ? "not_found" : "provider_error", "Agents API 请求失败", {
			retryable: httpStatus === 408 || httpStatus === 409 || httpStatus === 429 || httpStatus >= 500,
		});
	}
}

function transportError() {
	return new KitError("provider_error", "Agents API 连接中断或请求超时", { retryable: true });
}

function sseBody(response: Response) {
	const body = response.body;
	if (!body || !/^text\/event-stream\b/i.test(response.headers.get("content-type") ?? "")) {
		void body?.cancel().catch(() => undefined);
		throw upstreamProtocolError();
	}
	return body;
}

function watchStream(timeoutMs: number, onReady?: () => void) {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout>;
	let ready = false;
	function reset() {
		clearTimeout(timer);
		timer = setTimeout(() => controller.abort(), timeoutMs);
		timer.unref();
	}
	reset();
	return {
		signal: controller.signal,
		onComment(comment: string) {
			if (ready) {
				reset();
				return;
			}
			if (comment.trim() !== "connected") return;
			ready = true;
			reset();
			onReady?.();
		},
		onData() {
			if (!ready) throw upstreamProtocolError();
			reset();
		},
		close() {
			clearTimeout(timer);
			controller.abort();
		},
	};
}

async function* readProjectedEvents(
	response: Response,
	sessionId: string,
	signal: AbortSignal,
	stream: ReturnType<typeof watchStream>,
	syncActions?: ChatStreamOptions["syncActions"],
	pendingSnapshot?: ChatStreamOptions["readySnapshot"],
) {
	const project = createAgentsEventProjection(sessionId);
	for await (const frame of createSseStream(sseBody(response), {
		signal,
		maxFrameChars: 2 * 1024 * 1024,
		utf8Fatal: true,
		flushOnEnd: false,
		onComment: stream.onComment,
	})) {
		stream.onData();
		if (frame.data === "[DONE]") throw transportError();
		const raw = JSON.parse(frame.data);
		let event = project(raw);
		if (raw.type === "agent.session.requires_action" && !raw.subagent_id) {
			await syncActions?.(signal);
			// Session 级通知可能没有 turn_id。审批身份以当前待处理调用为准。
			event = (await pendingSnapshot?.(signal)) ?? event;
		}
		if (event) yield event;
	}
	throw transportError();
}

async function* withReadySnapshot(
	events: ReturnType<typeof readProjectedEvents>,
	initial: Promise<SessionEvent | undefined>,
	signal: AbortSignal,
	stream: ReturnType<typeof watchStream>,
) {
	// connected 是 SSE 注释，可能长时间没有数据帧；恢复的待确认状态也要立即交付。
	const first = events.next();
	try {
		await Promise.race([initial, first]);
		const recovered = await initial;
		if (recovered && !signal.aborted) yield recovered;
		const pending = await first;
		if (!pending.done) yield pending.value;
		yield* events;
	} finally {
		stream.close();
		await events.return(undefined);
	}
}

type ChatStreamOptions = NonNullable<Parameters<SessionGateway["streamEvents"]>[1]> & {
	readySnapshot?: (signal: AbortSignal) => Promise<SessionEvent | undefined>;
	syncActions?: (signal: AbortSignal) => Promise<void>;
};

function queueActionChecks(check?: ChatStreamOptions["syncActions"]) {
	if (!check) return;
	let pending = Promise.resolve();
	return (signal: AbortSignal) => {
		pending = pending.then(() => check(signal));
		return pending;
	};
}

function sessionInfo(raw: z.infer<typeof sessionResponse>) {
	const status = raw.status === "in_progress" ? "running" : raw.status === "requires_action" ? "idle" : raw.status;
	return {
		session_id: raw.id,
		status,
		...(raw.usage ? { usage: raw.usage } : {}),
		...(raw.status === "requires_action" ? { stop_reason: { type: "requires_action" } } : {}),
	};
}

function matchStart(items: unknown[], startId: string) {
	const matches = items.filter((item) => startMarker.safeParse(item).data?.metadata?.kit_start_id === startId);
	if (!matches.length) return undefined;
	const parsed = startedSessionResponse.safeParse(matches[0]);
	if (matches.length !== 1 || !parsed.success) throw upstreamProtocolError();
	return sessionInfo(parsed.data);
}

export function createAgentsChatGateway({
	apiKey,
	baseUrl,
	fetcher = fetch,
	streamTimeoutMs = 45_000,
}: {
	apiKey: string;
	baseUrl: string;
	fetcher?: typeof fetch;
	streamTimeoutMs?: number;
}) {
	const headers = { Authorization: `Bearer ${apiKey}`, "OpenAI-Beta": "agents=v1" };

	async function request(path: string, init: RequestInit, expected: number, signal: AbortSignal) {
		try {
			const res = await fetcher(`${baseUrl}${path}`, { ...init, signal, redirect: "error" });
			if (res.status !== expected) {
				void res.body?.cancel().catch(() => undefined);
				throw new AgentsHttpError(res.status);
			}
			return res;
		} catch (error) {
			if (error instanceof AgentsHttpError) throw error;
			throw transportError();
		}
	}

	async function json<T>(
		path: string,
		schema: z.ZodType<T>,
		{
			method = "GET",
			body,
			status = 200,
			signal: owner,
		}: {
			method?: "GET" | "POST" | "DELETE";
			body?: object;
			status?: number;
			signal?: AbortSignal;
		} = {},
	): Promise<T> {
		const timeout = AbortSignal.timeout(requestTimeoutMs);
		const signal = owner ? AbortSignal.any([owner, timeout]) : timeout;
		const init: RequestInit = { method, headers };
		if (body) {
			init.body = JSON.stringify(body);
			init.headers = { ...headers, "Content-Type": "application/json" };
		}
		try {
			const res = await request(path, init, status, signal);
			const parsed = schema.safeParse(await res.json());
			if (!parsed.success) throw upstreamProtocolError();
			return parsed.data;
		} catch (error) {
			owner?.throwIfAborted();
			if (error instanceof KitError) throw error;
			if (timeout.aborted) throw transportError();
			throw upstreamProtocolError();
		}
	}

	async function page(path: string, order: "asc" | "desc", limit: number, after?: string | null, signal?: AbortSignal) {
		const result = await json(pagePath(path, order, limit, after), pageResponse, { signal });
		if (
			result.data.length > limit ||
			(result.has_more && (!result.data.length || !result.last_id || result.last_id === after))
		)
			throw upstreamProtocolError();
		return result;
	}

	async function postEvent(sessionId: string, event: object, idempotencyKey?: string) {
		const response = await request(
			`${sessionPath(sessionId)}/events`,
			{
				method: "POST",
				headers: {
					...headers,
					"Content-Type": "application/json",
					...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
				},
				body: JSON.stringify({ events: [event] }),
			},
			202,
			AbortSignal.timeout(requestTimeoutMs),
		);
		void response.body?.cancel().catch(() => undefined);
	}

	async function historyPage(cursor: Cursor, limit: number, signal?: AbortSignal) {
		const { sessionId, afterTurn, turnId, afterItem, statusOnly } = cursor;
		const turns = await page(`${sessionPath(sessionId)}/turns`, "asc", 1, afterTurn, signal);
		if (!turns.data.length && !turnId) return { events: [], next_page_token: null };
		const turn = parseAgentsTurn(turns.data[0], sessionId);
		if (turnId && turn.id !== turnId) throw upstreamProtocolError();
		const following = turns.has_more ? nextCursor({ sessionId, afterTurn: turn.id }) : null;
		if (statusOnly) return { events: [toAgentsTurnEvent(turn)], next_page_token: following };
		const items = await page(turnItemsPath(sessionId, turn.id), "asc", limit, afterItem, signal);
		const events = items.data.flatMap((item) => toAgentsItemEvent(parseAgentsItem(item, turn.id)) ?? []);
		if (items.has_more && items.last_id) {
			return {
				events,
				next_page_token: nextCursor({ sessionId, afterTurn, turnId: turn.id, afterItem: items.last_id }),
			};
		}
		if (events.length === limit)
			return { events, next_page_token: nextCursor({ sessionId, afterTurn, turnId: turn.id, statusOnly: true }) };
		return { events: [...events, toAgentsTurnEvent(turn)], next_page_token: following };
	}

	async function sessionAgentOverride(
		agentId: string,
		local?: AgentsSessionTools,
		selection?: LocalWorkspaceSelection,
	) {
		const agent = await json(`/agents/${encodeURIComponent(agentId)}`, agentResponse).catch((error) => {
			// 这里只发了 GET，此时可以确定首轮还没有提交。
			throw new GatewaySendRejectedError(error instanceof AgentsHttpError ? error.httpStatus : 503);
		});
		if (agent.id !== agentId || agent.multi_agent?.enabled) throw new GatewaySendRejectedError(409);
		const combined = sessionToolOverride(agent.tools, local?.definitions);
		const override = {
			...(local?.definitions.length
				? { instructions: workspaceInstructions(local, selection, agent.instructions) }
				: {}),
			...(agent.multi_agent ? { multi_agent: null } : {}),
			...(combined ? { tools: combined } : {}),
		};
		return Object.keys(override).length ? override : undefined;
	}

	async function createSession(input: Parameters<SessionGateway["createSession"]>[0], local?: AgentsSessionTools) {
		const start = input.agentsStart;
		if (!start) throw new KitError("invalid_request", "Agents API 新会话需要首条消息");
		const tools = local?.definitions;
		const override = await sessionAgentOverride(input.agentId, local, start.localWorkspace);
		const kitLocalTools = JSON.stringify(tools?.map(({ name }) => name) ?? []);
		try {
			const raw = await json("/agents/sessions", startedSessionResponse, {
				method: "POST",
				status: 201,
				body: {
					agent_id: input.agentId,
					agent: override,
					environment: { type: tools?.length ? "openai_hosted" : "none" },
					input: start.text,
					metadata: { kit_start_id: start.id, kit_local_tools: kitLocalTools },
				},
			});
			if (raw.metadata.kit_start_id !== start.id || raw.metadata.kit_local_tools !== kitLocalTools)
				throw upstreamProtocolError();
			return sessionInfo(raw);
		} catch (error) {
			if (error instanceof AgentsHttpError && isSendRejection(error.httpStatus))
				throw new GatewaySendRejectedError(error.httpStatus);
			throw error;
		}
	}

	async function initialHistoryReady(sessionId: string, signal: AbortSignal) {
		const turns = await page(`${sessionPath(sessionId)}/turns`, "asc", 1, null, signal);
		if (!turns.data.length) return false;
		const turn = parseAgentsTurn(turns.data[0], sessionId);
		const items = await page(turnItemsPath(sessionId, turn.id), "asc", 100, null, signal);
		const messages = items.data.map((item) => parseAgentsItem(item, turn.id)).filter((item) => item.type === "message");
		const user = messages.some((item) => item.role === "user");
		const reply = messages.some((item) => item.role === "assistant");
		return user && (turn.status !== "completed" || reply);
	}

	async function readSession(sessionId: string, signal?: AbortSignal) {
		const raw = await json(sessionPath(sessionId), sessionResponse, { signal });
		if (raw.id !== sessionId) throw upstreamProtocolError();
		return raw;
	}

	const gateway = {
		createSession,
		async getSession(sessionId) {
			try {
				return sessionInfo(await readSession(sessionId));
			} catch (error) {
				if (error instanceof AgentsHttpError && error.httpStatus === 404) return null;
				throw error;
			}
		},
		async deleteSession(sessionId) {
			const raw = await json(sessionPath(sessionId), z.object({ id: agentsId, deleted: z.literal(true) }), {
				method: "DELETE",
			});
			if (raw.id !== sessionId) throw upstreamProtocolError();
		},
		async sendMessage(sessionId, input) {
			const key = input.clientMessageId && createHash("sha256").update(input.clientMessageId).digest("hex");
			try {
				await postEvent(
					sessionId,
					{
						type: "agent.session.input.message",
						input: [{ role: "user", content: [{ type: "input_text", text: input.text }] }],
					},
					key,
				);
			} catch (error) {
				if (error instanceof AgentsHttpError && isSendRejection(error.httpStatus))
					throw new GatewaySendRejectedError(error.httpStatus);
				throw error;
			}
			return { event_ids: [] };
		},
		interrupt(sessionId) {
			return postEvent(sessionId, { type: "agent.session.input.cancel" });
		},
		async listEvents(sessionId, options = {}) {
			const limit = Math.min(options.limit ?? 100, 100);
			let cursor = readCursor(options.pageToken, sessionId);
			for (;;) {
				const result = await historyPage(cursor, limit, options.signal);
				if (options.pageToken || !options.afterId) return result;
				const index = result.events.findIndex((event) => event.event_id === options.afterId);
				if (index >= 0) return { ...result, events: result.events.slice(index + 1) };
				if (!result.next_page_token) throw new KitError("invalid_request", "找不到指定的历史事件游标");
				cursor = readCursor(result.next_page_token, sessionId);
			}
		},
		async *streamEvents(sessionId, options: ChatStreamOptions = {}) {
			const syncActions = queueActionChecks(options.syncActions);
			let onInitial!: (event: SessionEvent | undefined) => void;
			const initial = new Promise<SessionEvent | undefined>((resolve) => {
				onInitial = resolve;
			});
			let actionError: unknown;
			const stream = watchStream(streamTimeoutMs, () => {
				options.onReady?.();
				// SSE 不回放断线前的通知，就绪后重新查询 Session 的待处理函数。
				void (async () => {
					await syncActions?.(signal);
					onInitial(await options.readySnapshot?.(signal));
				})().catch((error: unknown) => {
					onInitial(undefined);
					actionError = error;
					stream.close();
				});
			});
			const signal = options.signal ? AbortSignal.any([options.signal, stream.signal]) : stream.signal;
			try {
				const res = await request(
					`${sessionPath(sessionId)}/events`,
					{
						headers: { ...headers, Accept: "text/event-stream" },
					},
					200,
					signal,
				);
				const events = readProjectedEvents(res, sessionId, signal, stream, syncActions, options.readySnapshot);
				if (!options.readySnapshot) yield* events;
				else {
					yield* withReadySnapshot(events, initial, signal, stream);
				}
			} catch (error) {
				options.signal?.throwIfAborted();
				if (actionError instanceof KitError) throw actionError;
				if (error instanceof KitError) throw error;
				throw error instanceof SyntaxError ? upstreamProtocolError() : transportError();
			} finally {
				stream.close();
			}
		},
	} satisfies SessionGateway;

	return {
		...gateway,
		async readRequiredActions(sessionId: string, signal: AbortSignal) {
			const state = await readSession(sessionId, signal);
			if (state.status !== "requires_action")
				return { calls: [], registered: undefined, localTools: undefined, explicitLocalTools: false };
			const snapshot = toolSnapshot.safeParse(state.agent);
			const registered = snapshot.success
				? new Set(
						snapshot.data.tools.flatMap((tool) => {
							const parsed = functionName.safeParse(tool);
							return parsed.success ? [parsed.data.name] : [];
						}),
					)
				: undefined;
			const calls = (state.required_actions ?? []).flatMap((action) => {
				const parsed = functionCall.safeParse(action);
				return parsed.success ? [parsed.data] : [];
			});
			const explicit = explicitLocalToolRegistrations(state.metadata);
			return {
				calls,
				registered,
				explicitLocalTools: explicit !== undefined,
				localTools: explicit ?? localToolRegistrations(state.metadata, state.environment, registered),
			};
		},
		postToolResult(sessionId: string, action: AgentsFunctionCall, result: AgentsFunctionResult, key: string) {
			return postEvent(
				sessionId,
				{ type: "agent.session.input.tool_result", turn_id: action.turn_id, call_id: action.call_id, ...result },
				key,
			);
		},
		async findStart(agentId: string, startId: string) {
			const params = new URLSearchParams({ agent_id: agentId });
			const signal = AbortSignal.timeout(requestTimeoutMs);
			const cursors = new Set<string>();
			let after: string | undefined;
			for (let i = 0; i < 4; i++) {
				const result = await json(`${pagePath("/agents/sessions", "desc", 100, after)}&${params}`, pageResponse, {
					signal,
				});
				const found = matchStart(result.data, startId);
				if (found) return found;
				if (!result.has_more) return null;
				if (!result.last_id || cursors.has(result.last_id)) throw upstreamProtocolError();
				after = result.last_id;
				cursors.add(after);
			}
			return null;
		},
		/** 首轮可能在订阅前结束。等待持久用户项及已完成回合的答复，一次分页恢复真实身份。 */
		async waitForInitialHistory(sessionId: string, owner?: AbortSignal) {
			const deadline = AbortSignal.timeout(6_000);
			const signal = owner ? AbortSignal.any([owner, deadline]) : deadline;
			try {
				while (!(await initialHistoryReady(sessionId, signal))) {
					await delay(250, undefined, { signal });
				}
			} catch (error) {
				owner?.throwIfAborted();
				if (!deadline.aborted) throw error;
				throw new KitError("provider_error", "首轮历史正在同步，请重试", { retryable: true });
			}
		},
		async readHead(sessionId: string, signal?: AbortSignal) {
			const [turns, items] = await Promise.all([
				page(`${sessionPath(sessionId)}/turns`, "desc", 1, null, signal),
				page(`${sessionPath(sessionId)}/items`, "desc", 1, null, signal),
			]);
			const item = items.data.length ? z.object({ id: agentsId }).safeParse(items.data[0]) : null;
			if (item && !item.success) throw upstreamProtocolError();
			return {
				turn: turns.data.length ? parseAgentsTurn(turns.data[0], sessionId) : null,
				itemId: item?.data.id ?? null,
			};
		},
		/** 一次 Kit 发送提交一条根用户输入。水位后出现多个根 Turn 时，保留待确认。 */
		async readEvidence(sessionId: string, before: AgentsSendWatermark, signal?: AbortSignal, observed?: SessionEvent) {
			const turns = await page(`${sessionPath(sessionId)}/turns`, "asc", 2, before.turnId, signal);
			if (turns.data.length !== 1 || turns.has_more) return null;
			const turn = parseAgentsTurn(turns.data[0], sessionId);
			if (turn.id === before.turnId) return null;
			if (
				observed?.type === "message" &&
				observed.role === "user" &&
				observed.event_id &&
				observed.event_id !== before.itemId &&
				observed.metadata?.turn_id === turn.id
			) {
				return { turn, ended: agentsTurnEnded(turn), event: observed };
			}
			const items = await page(turnItemsPath(sessionId, turn.id), "asc", 100, null, signal);
			const inputs = items.data
				.map((item) => parseAgentsItem(item, turn.id))
				.filter((item) => item.type === "message" && item.role === "user");
			const input = inputs[0];
			if (inputs.length !== 1 || !input || input.id === before.itemId) return null;
			const event = toAgentsItemEvent(input);
			return event ? { turn, ended: agentsTurnEnded(turn), event } : null;
		},
	};
}

export type AgentsChatGateway = ReturnType<typeof createAgentsChatGateway>;
