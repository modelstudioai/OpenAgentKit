import { EventEmitter, once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@openagentkit/sdk/protocol";
import { createSseStream } from "@openagentkit/sdk/stream";
import { setDefaultFetch } from "@openagentpack/sdk";
import { afterEach, expect, vi } from "vitest";
import { createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { createKitServices } from "../../src/services/index.ts";
import { openDatabase } from "../../src/store/db.ts";

type Item = {
	id: string;
	turn_id: string;
	type: "message";
	role: "user" | "assistant";
	status: string;
	content: { type: string; text: string }[];
};
type Turn = { id: string; session_id: string; status: string; items: Item[] };
type FunctionCall = { call_id: string; name?: string; arguments: unknown };
export type FixtureTool = { type: string; name?: string } & Record<string, unknown>;
type RemoteSession = {
	id: string;
	status: "idle" | "in_progress" | "requires_action";
	turns: Turn[];
	usage: { input_tokens: number; output_tokens: number } | null;
	metadata?: { kit_start_id: string; kit_local_tools?: string };
	agent?: { tools: FixtureTool[]; instructions?: string };
	environment?: { type: "none" | "openai_hosted" };
	required_actions?: (FunctionCall & { type: "function_call"; turn_id: string })[];
};

const upstream = "https://agents.example.test/compatible-mode/v1";
const ma = "https://ma.example.test/api/v1/agentstudio";

function makeProvider(fileTool = false) {
	const sessions = new Map<string, RemoteSession>();
	const receivedResults = new Set<string>();
	const resultEvents = new EventEmitter();
	const subscribers = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
	const calls: { method: string; path: string; body?: unknown }[] = [];
	let nextFrame = 0;
	let nextSession = 0;
	let deferReady = false;
	let uncertainStart = false;
	let hideStarts = false;
	let delayedHistoryReads = 0;
	let uncertainSend = false;
	let uncertainToolResult = false;
	let uncertainDelete = false;
	let legacyCalls = 0;
	let savedTools: FixtureTool[] = [];
	let savedInstructions: string | undefined;
	const enc = new TextEncoder();
	function emit(session: RemoteSession, turn: Turn, type: string, fields: Record<string, unknown>) {
		subscribers.get(session.id)?.enqueue(
			enc.encode(
				`data: ${JSON.stringify({
					type: `agent.session.turn.${type}`,
					session_id: session.id,
					event_id: `frame_${++nextFrame}`,
					turn_id: turn.id,
					...fields,
				})}\n\n`,
			),
		);
	}
	function emitSession(session: RemoteSession) {
		subscribers.get(session.id)?.enqueue(
			enc.encode(
				`data: ${JSON.stringify({
					type: `agent.session.${session.status}`,
					event_id: `frame_${++nextFrame}`,
					session: { id: session.id, status: session.status, required_actions: session.required_actions },
				})}\n\n`,
			),
		);
	}
	function requireTools(id: string, calls: FunctionCall[]) {
		const session = sessions.get(id)!;
		const turn = session.turns.at(-1)!;
		turn.status = "waiting";
		session.status = "requires_action";
		session.required_actions = calls.map((call) => ({
			name: "local_read",
			...call,
			type: "function_call",
			turn_id: turn.id,
		}));
		emitSession(session);
	}
	function responseItem(turn: Turn): Item {
		return {
			id: `answer_${turn.id}`,
			turn_id: turn.id,
			role: "assistant",
			type: "message",
			status: "in_progress",
			content: [],
		};
	}
	function startAnswer(id: string) {
		const session = sessions.get(id)!;
		const turn = session.turns.at(-1)!;
		const answer = responseItem(turn);
		emit(session, turn, "item.added", { item: answer });
		emit(session, turn, "output_text.delta", { item_id: answer.id, content_index: 0, delta: "新" });
		emit(session, turn, "output_text.delta", { item_id: answer.id, content_index: 0, delta: "回答" });
	}
	function complete(id: string, status: "completed" | "cancelled" | "failed" = "completed") {
		const session = sessions.get(id)!;
		const turn = session.turns.at(-1)!;
		const answer = responseItem(turn);
		answer.status = status === "cancelled" ? "incomplete" : status;
		answer.content = [{ type: "output_text", text: "新回答" }];
		turn.items.push(answer);
		emit(session, turn, "item.done", { item: answer });
		turn.status = status;
		session.status = "idle";
		session.required_actions = [];
		session.usage = { input_tokens: 10 * session.turns.length, output_tokens: 6 * session.turns.length };
		emit(session, turn, turn.status, { turn });
		emitSession(session);
	}
	function createSession(metadata?: RemoteSession["metadata"]) {
		const session: RemoteSession = { id: `sess_${++nextSession}`, status: "idle", turns: [], usage: null, metadata };
		sessions.set(session.id, session);
		return session;
	}
	function addTurn(session: RemoteSession, content: Item["content"]) {
		const turn: Turn = {
			id: `turn_${session.turns.length + 1}`,
			session_id: session.id,
			status: "in_progress",
			items: [],
		};
		const user: Item = {
			id: `user_${turn.id}`,
			turn_id: turn.id,
			type: "message",
			role: "user",
			status: "completed",
			content,
		};
		turn.items.push(user);
		session.turns.push(turn);
		session.status = "in_progress";
		return { turn, user };
	}
	function closeStream(id: string) {
		const subscriber = subscribers.get(id);
		subscribers.delete(id);
		subscriber?.close();
	}
	function page(entries: { id: string }[], search: URLSearchParams) {
		const rows = search.get("order") === "desc" ? [...entries].reverse() : entries;
		const after = search.get("after");
		const start = after ? rows.findIndex((entry) => entry.id === after) + 1 : 0;
		const limit = Number(search.get("limit") ?? "100");
		const data = rows.slice(start, start + limit);
		return Response.json({ data, has_more: start + data.length < rows.length, last_id: data.at(-1)?.id ?? null });
	}
	function openStream(session: RemoteSession, init?: RequestInit) {
		expect(new Headers(init?.headers).get("Accept")).toBe("text/event-stream");
		expect(new Headers(init?.headers).get("Last-Event-ID")).toBeNull();
		return new Response(
			new ReadableStream<Uint8Array>({
				start(controller) {
					subscribers.set(session.id, controller);
					controller.enqueue(enc.encode(": keepalive\n\n"));
					if (!deferReady) controller.enqueue(enc.encode(": connected\r\n\r\n"));
					init?.signal?.addEventListener("abort", () => closeStream(session.id), { once: true });
				},
				cancel() {
					subscribers.delete(session.id);
				},
			}),
			{ headers: { "Content-Type": "text/event-stream" } },
		);
	}
	function postEvent(
		session: RemoteSession,
		body: { events: { type: string; input: Item[]; call_id?: string }[] },
		init?: RequestInit,
	) {
		const event = body.events[0]!;
		if (event.type === "agent.session.input.cancel") {
			complete(session.id, "cancelled");
			return new Response(null, { status: 202 });
		}
		expect(new Headers(init?.headers).get("Idempotency-Key")).toMatch(/^[a-f0-9]{64}$/);
		if (event.type === "agent.session.input.tool_result") {
			const key = JSON.stringify([session.id, event.call_id]);
			receivedResults.add(key);
			resultEvents.emit(key);
			if (uncertainToolResult) {
				uncertainToolResult = false;
				throw new Error("fixture tool result transport closed");
			}
			return new Response(null, { status: 202 });
		}
		expect(event.type).toBe("agent.session.input.message");
		const { turn, user } = addTurn(session, event.input[0]!.content);
		if (uncertainSend) {
			uncertainSend = false;
			throw new Error("fixture transport closed");
		}
		emit(session, turn, "created", { turn: { ...turn, status: "queued" } });
		emitSession(session);
		emit(session, turn, "item.added", { item: user });
		return new Response(null, { status: 202 });
	}
	function deleteSession(session: RemoteSession) {
		if (uncertainDelete) {
			uncertainDelete = false;
			throw new Error("fixture deletion transport closed");
		}
		sessions.delete(session.id);
		return Response.json({ id: session.id, deleted: true });
	}
	function readSession(
		session: RemoteSession,
		segment: string | undefined,
		turnId: string | undefined,
		search: URLSearchParams,
	) {
		if (segment === "turns") {
			const entries = turnId ? (session.turns.find((turn) => turn.id === turnId)?.items ?? []) : session.turns;
			if (turnId && delayedHistoryReads > 0) {
				delayedHistoryReads--;
				return page(entries.slice(0, 1), search);
			}
			return page(entries, search);
		}
		if (segment === "items")
			return page(
				session.turns.flatMap((turn) => turn.items),
				search,
			);
		expect(segment).toBeUndefined();
		return Response.json(session);
	}
	function sessionRoute(url: URL, path: string, method: string, body: unknown, init?: RequestInit) {
		const [, id, segment, turnId] = /^\/agents\/sessions\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+))?/.exec(path) ?? [];
		const session = sessions.get(id ?? "");
		if (!session) return Response.json({}, { status: 404 });
		if (segment === "events") {
			if (method === "POST") return postEvent(session, body as Parameters<typeof postEvent>[1], init);
			return openStream(session, init);
		}
		if (method === "DELETE") return deleteSession(session);
		return readSession(session, segment, turnId, url.searchParams);
	}
	function postSession(body: Pick<RemoteSession, "agent" | "environment" | "metadata"> & { input: string }) {
		expect(body).toEqual({
			agent_id: "agent_fixture",
			...(fileTool ? { agent: { tools: expect.any(Array), instructions: expect.any(String) } } : {}),
			environment: { type: fileTool ? "openai_hosted" : "none" },
			input: expect.any(String),
			metadata: {
				kit_start_id: expect.stringMatching(/^[a-f0-9]{64}$/),
				kit_local_tools: fileTool ? expect.any(String) : "[]",
			},
		});
		const session = createSession(body.metadata);
		session.agent = body.agent;
		session.environment = body.environment;
		addTurn(session, [{ type: "input_text", text: body.input }]);
		if (uncertainStart) {
			uncertainStart = false;
			throw new Error("fixture creation transport closed");
		}
		return Response.json(session, { status: 201 });
	}
	function agentsRoute(url: URL, path: string, method: string, body: unknown, init?: RequestInit) {
		if (path === "/agents/agent_fixture") {
			return Response.json({ id: "agent_fixture", tools: savedTools, instructions: savedInstructions });
		}
		if (path !== "/agents/sessions") return sessionRoute(url, path, method, body, init);
		if (method === "POST") return postSession(body as Parameters<typeof postSession>[0]);
		expect(url.searchParams.get("agent_id")).toBe("agent_fixture");
		return page(hideStarts ? [] : [...sessions.values()], url.searchParams);
	}
	const fetcher: typeof fetch = async (input, init) => {
		const url = new URL(String(input));
		const path = url.pathname.replace("/compatible-mode/v1", "");
		const method = init?.method ?? "GET";
		const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
		calls.push({ method, path, body });
		expect(url.origin).toBe("https://agents.example.test");
		expect(new Headers(init?.headers).get("OpenAI-Beta")).toBe("agents=v1");
		return agentsRoute(url, path, method, body, init);
	};
	const sdkFetch: typeof fetch = async (input, init) => {
		legacyCalls++;
		if (init?.method === "POST") {
			expect(String(input)).toBe(`${ma}/sessions`);
			expect(JSON.parse(String(init.body))).toMatchObject({ agent: "agent_native" });
			return Response.json({ id: "ma_fixture_session", status: "idle" }, { status: 201 });
		}
		expect(init?.method ?? "GET").toBe("GET");
		expect(String(input)).toBe(`${ma}/sessions/ma_fixture_session`);
		return Response.json({
			id: "ma_fixture_session",
			status: "idle",
			agent: "agent_native",
			environment_id: "env_native",
		});
	};
	vi.stubGlobal("fetch", fetcher);
	setDefaultFetch(sdkFetch);
	return {
		calls,
		createSession,
		startAnswer,
		requireTools,
		complete,
		omitUsage: (id: string) => {
			sessions.get(id)!.usage = null;
		},
		closeStream,
		async waitForToolResult(sessionId: string, callId: string) {
			const key = JSON.stringify([sessionId, callId]);
			if (!receivedResults.has(key)) await once(resultEvents, key);
		},
		waitForSubscriber: (id: string) => vi.waitFor(() => expect(subscribers.has(id)).toBe(true)),
		deferReady: () => {
			deferReady = true;
		},
		connect: (id: string) => {
			deferReady = false;
			subscribers.get(id)!.enqueue(enc.encode(": connected\r\n\r\n"));
		},
		legacyCalls: () => legacyCalls,
		failNextStartResponse: () => {
			uncertainStart = true;
			hideStarts = true;
		},
		showStarts: () => {
			hideStarts = false;
		},
		delayFirstReply: () => {
			delayedHistoryReads = 1;
		},
		failNextSendResponse: () => {
			uncertainSend = true;
		},
		failNextToolResultResponse: () => {
			uncertainToolResult = true;
		},
		inspectSession: (id: string) => sessions.get(id)!,
		setSavedTools: (tools: FixtureTool[]) => {
			savedTools = tools;
		},
		setSavedInstructions: (value: string) => {
			savedInstructions = value;
		},
		useLegacyTools: (id: string, names?: string[]) => {
			const session = sessions.get(id)!;
			delete session.metadata?.kit_local_tools;
			session.environment = names ? { type: "none" } : undefined;
			session.agent = names ? { tools: names.map((name) => ({ type: "function", name })) } : undefined;
		},
		failNextDeleteResponse: () => {
			uncertainDelete = true;
		},
		writes: (method: string, path: string) => calls.filter((call) => call.method === method && call.path === path),
		toolResults: (sessionId: string) =>
			calls
				.filter((call) => call.method === "POST" && call.path === `/agents/sessions/${sessionId}/events`)
				.flatMap((call) => (call.body as { events: { type: string; call_id?: string; output?: string }[] }).events)
				.filter((event) => event.type === "agent.session.input.tool_result"),
	};
}

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
	setDefaultFetch(undefined);
	vi.unstubAllGlobals();
});

const json = { "Content-Type": "application/json", "x-kit-protocol-version": PROTOCOL_VERSION };
const password = "Agents!Fixture2026";
export const routeTestTimeoutMs = 15_000;
export async function setup(fileTool = false) {
	const fake = makeProvider(fileTool);
	const dataDir = mkdtempSync(join(tmpdir(), "kit-agents-chat-"));
	cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
	const fileRoot = join(dataDir, "shared");
	if (fileTool) mkdirSync(fileRoot);
	const env = {
		KIT_DATA_DIR: dataDir,
		KIT_GATEWAY: "sdk",
		BAILIAN_API_KEY: "fixture-token",
		BAILIAN_BASE_URL: ma,
		BAILIAN_AGENTS_BASE_URL: upstream,
		KIT_AGENTS_CHAT_ENABLED: "true",
		KIT_AGENTS_CHAT_BINDINGS: JSON.stringify({ pilot: "agent_fixture" }),
		...(fileTool ? { KIT_AGENTS_CHAT_FILE_ROOTS: JSON.stringify({ pilot: fileRoot }) } : {}),
	};
	const config = loadConfig(env);
	function open(override = config) {
		const services = createKitServices(override, openDatabase(dataDir));
		let closing: Promise<void> | undefined;
		const close = () => (closing ??= services.close());
		cleanup.push(close);
		return { services, app: createApp(services), close };
	}
	const { services, app } = open();
	await services.catalog.upsert({ slug: "pilot", display_name: "Agents fixture", remote_agent_id: "agent_native" });
	await services.catalog.setStatus("pilot", "listed");
	async function login(username: string) {
		const { member } = await services.members.create(
			{
				username,
				display_name: username,
				auth_type: "local",
				password_mode: "custom",
				password,
			},
			"fixture",
		);
		const loginResult = await services.memberAuth.login({ username: member.username, password });
		return { ...json, authorization: `Bearer ${loginResult.access_token}` };
	}
	const headers = await login("pilot-member");
	function request(path: string, method = "GET", body?: object) {
		return app.request(path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
	}
	async function create(key?: string) {
		const response = await request("/api/kit/sessions", "POST", {
			agent_slug: "pilot",
			...(key ? { initial_message: { text: "首轮文本", client_message_id: key } } : {}),
		});
		expect(response.status).toBe(201);
		const body = (await response.json()) as { data: { session_id: string; session_api?: string } };
		return body.data;
	}
	async function seed() {
		const { id } = fake.createSession();
		const me = await services.memberAuth.resolve(headers.authorization.slice(7));
		await services.sessionIndex.create({
			sessionId: id,
			agentSlug: "pilot",
			sessionApi: "agents",
			subjectId: me.view.member!.member_id,
		});
		return id;
	}
	return { fake, config, env, open, app, request, create, seed, login, headers, services, dataDir, fileRoot };
}

export function kitPath(id: string) {
	return `/api/kit/sessions/${id}`;
}

export async function openedStream(response: Response) {
	expect(response.status).toBe(200);
	const controller = new AbortController();
	cleanup.push(() => controller.abort());
	const iterator = createSseStream(response.body!, { signal: controller.signal });
	async function until(match: (frame: Awaited<ReturnType<typeof iterator.next>>["value"]) => boolean) {
		for (;;) {
			const frame = await iterator.next();
			if (frame.done) throw new Error("Kit stream ended early");
			if (match(frame.value)) return frame.value;
		}
	}
	await until((frame) => frame?.event === "ready");
	return {
		until,
		close: async () => {
			controller.abort();
			await iterator.return();
		},
	};
}
