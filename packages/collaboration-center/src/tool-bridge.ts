import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Ajv } from "ajv";
import type { Context, Hono } from "hono";
import type { Pool } from "pg";
import * as z from "zod";
import type { DeviceFunction, FunctionAction, ToolResult } from "./managed-agents-api.js";
import { type BashPreview, digest, type LocalScope, type Session, sameLocalScope, type Tool } from "./store.js";

const ajv = new Ajv({ strict: false, addUsedSchema: false, validateFormats: false });
export const validateTool = (tool: Tool) => ajv.compile(tool.parameters);
const protocolVersions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const jsonObject = z.record(z.string(), z.unknown());
const idSchema = z.uuid();
const callSchema = z.object({ name: z.string(), arguments: jsonObject.default({}) });
const requestSchema = z.object({
	jsonrpc: z.literal("2.0"),
	method: z.string(),
	id: z.union([z.number().int(), z.string()]).optional(),
	params: jsonObject.optional(),
});
const resultSchema = z.object({ success: z.boolean(), output: z.string().optional(), error: z.string().optional() });
const tools = [
	{
		name: "list_device_tools",
		description: "List online device tools in this session. Pass nextCursor as after to load another page.",
		inputSchema: { type: "object", properties: { after: { type: "string" } }, additionalProperties: false },
	},
	{
		name: "invoke_device_tool",
		description: "Run a registered device tool. Discover its toolId and argument schema using list_device_tools.",
		inputSchema: {
			type: "object",
			properties: { toolId: { type: "string" }, arguments: { type: "object" } },
			required: ["toolId", "arguments"],
			additionalProperties: false,
		},
	},
];
type ActiveCall = {
	preview?: BashPreview;
	args: Record<string, unknown>;
	finish: (result: ToolResult) => void;
};
type RelayMessage =
	| { type: "args"; ticket: string; from: string; invocation: string }
	| { type: "review"; ticket: string; from: string; invocation: string }
	| { type: "preview"; ticket: string; from: string; invocation: string; preview: BashPreview }
	| { type: "result"; ticket: string; from: string; invocation: string; result: ToolResult }
	| { type: "reply"; ticket: string; value: unknown };
type RelayPayload = Exclude<RelayMessage, { type: "reply" }>;
const failed = (error: string): ToolResult => ({ success: false, error });
const toolDirectory = `
	SELECT t.name,t.description,t.parameters,t.approval,t.device_id,t.fingerprint,t.connection_bound,t.generation,d.label,t.local_scopes -> $2::text AS local_scope,
		(d.id::text || '/' || t.name) AS tool_id
	FROM collaboration_tools t JOIN collaboration_devices d ON d.id=t.device_id
	WHERE d.group_id=$1 AND NOT d.revoked AND d.online_until>now() AND t.generation=d.generation
		AND (t.local_scopes IS NULL OR t.local_scopes ? $2::text)
`;
const toolKey = "(d.id::text || '/' || t.name) COLLATE \"C\"";
type ToolRoute = Tool & {
	local_scope: LocalScope | null;
	device_id: string;
	label: string;
	fingerprint: string;
	tool_id: string;
	connection_bound: boolean;
	generation: number;
};

function initialStatus(tool: ToolRoute, input: Record<string, unknown>) {
	if (!tool.local_scope || tool.name !== "local_bash") return tool.approval ? "waiting_approval" : "queued";
	if (input.action === "stop") return "waiting_preview";
	const keys = Object.keys(input);
	if (input.action === "list" && keys.length === 1) return "queued";
	if (input.action === "logs" && typeof input.job_id === "string" && keys.length === 2) return "queued";
	return "waiting_approval";
}

function initialize(requested: unknown) {
	const protocolVersion = protocolVersions.find((version) => version === requested) ?? protocolVersions[0];
	return {
		protocolVersion,
		capabilities: { tools: {} },
		serverInfo: { name: "openagentkit-device-tools", version: "0.1.0" },
	};
}

export function createToolBridge(
	pool: Pool,
	secret: string | undefined,
	origins: Set<string>,
	functionsEnabled = false,
) {
	const node = `collab_mcp_${randomUUID().replaceAll("-", "")}`;
	const closing = new AbortController();
	const active = new Map<string, ActiveCall>();
	const requests = new Map<string, (value: unknown) => void>();
	const fragments = new Map<string, { parts: (string | undefined)[]; timer: NodeJS.Timeout }>();
	let listener: Promise<void> | undefined;

	function token(sessionId: string) {
		return secret
			? `${sessionId}.${createHmac("sha256", secret).update(`collaboration-mcp-v1:${sessionId}`).digest("hex")}`
			: undefined;
	}

	async function publish(channel: string, message: RelayMessage) {
		if (!/^collab_mcp_[0-9a-f]{32}$/.test(channel)) return;
		const encoded = Buffer.from(JSON.stringify(message)).toString("base64");
		const parts = encoded.match(/.{1,6000}/g) ?? [];
		if (!parts.length || parts.length > 16) throw new Error("Relay payload is too large");
		const id = randomUUID();
		await pool.query("SELECT pg_notify($1, payload) FROM unnest($2::text[]) AS payload", [
			channel,
			parts.map((part, index) => JSON.stringify([id, index, parts.length, part])),
		]);
	}

	function runLocally(message: RelayPayload) {
		const call = active.get(message.invocation);
		if (!call) return null;
		if (message.type === "args") return call.args;
		if (message.type === "review") return { arguments: call.args, ...(call.preview && { preview: call.preview }) };
		if (message.type === "preview") {
			call.preview = message.preview;
			return true;
		}
		if (message.type === "result") {
			call.finish(message.result);
			return true;
		}
		return null;
	}

	async function dispatch(message: RelayMessage) {
		if (message.type === "reply") requests.get(message.ticket)?.(message.value);
		else await publish(message.from, { type: "reply", ticket: message.ticket, value: runLocally(message) });
	}

	function receive(payload: string) {
		const [id, index, total, part] = JSON.parse(payload) as [string, number, number, string];
		if (total < 1 || total > 16 || index < 0 || index >= total) return;
		let entry = fragments.get(id);
		if (!entry) {
			entry = { parts: Array(total).fill(undefined), timer: setTimeout(() => fragments.delete(id), 3_000) };
			fragments.set(id, entry);
		}
		entry.parts[index] = part;
		if (entry.parts.includes(undefined)) return;
		clearTimeout(entry.timer);
		fragments.delete(id);
		const text = Buffer.from(entry.parts.join(""), "base64").toString();
		void dispatch(JSON.parse(text) as RelayMessage).catch(() => {});
	}

	function start() {
		if ((!secret && !functionsEnabled) || listener) return;
		listener = (async () => {
			while (!closing.signal.aborted) {
				await listen();
				await delay(500, undefined, { signal: closing.signal }).catch(() => {});
			}
		})();
	}

	async function listen() {
		const db = await pool.connect().catch(() => undefined);
		if (!db) return;
		const lost = new AbortController();
		db.on("error", () => lost.abort());
		db.on("notification", ({ payload }) => {
			if (!payload) return;
			try {
				receive(payload);
			} catch {
				/* Drop incomplete or invalid frames. */
			}
		});
		try {
			await db.query(`LISTEN ${node}`);
			await delay(2 ** 31 - 1, undefined, { signal: AbortSignal.any([closing.signal, lost.signal]) });
		} catch {
			// Reconnect until shutdown.
		} finally {
			db.release(true);
		}
	}

	async function rpc(
		target: string | null,
		body:
			| Omit<Extract<RelayPayload, { type: "args" }>, "ticket" | "from">
			| Omit<Extract<RelayPayload, { type: "review" }>, "ticket" | "from">
			| Omit<Extract<RelayPayload, { type: "preview" }>, "ticket" | "from">
			| Omit<Extract<RelayPayload, { type: "result" }>, "ticket" | "from">,
	) {
		if (!target) return null;
		const ticket = randomUUID();
		const message = { ...body, ticket, from: node };
		if (target === node) return runLocally(message);
		const response = Promise.withResolvers<unknown>();
		const timer = setTimeout(() => response.resolve(null), 2_500);
		requests.set(ticket, response.resolve);
		try {
			await publish(target, message);
			return await response.promise;
		} finally {
			clearTimeout(timer);
			requests.delete(ticket);
		}
	}

	async function authenticate(value: string | undefined) {
		if (!value || !/^[a-f0-9-]+\.[a-f0-9]{64}$/.test(value)) return undefined;
		const sessionId = value.split(".")[0];
		if (!sessionId || !idSchema.safeParse(sessionId).success) return undefined;
		const expected = token(sessionId);
		if (
			!expected ||
			!value ||
			expected.length !== value.length ||
			!timingSafeEqual(Buffer.from(expected), Buffer.from(value))
		)
			return undefined;
		return (
			await pool.query<Session>(
				"SELECT id,group_id FROM collaboration_sessions WHERE id=$1 AND left(remote_id,5)='sesn_'",
				[sessionId],
			)
		).rows[0];
	}

	async function list(session: Session, after: unknown): Promise<ToolResult> {
		const cursor = typeof after === "string" && after.length <= 101 ? after : "";
		const rows = (
			await pool.query<ToolRoute>(`${toolDirectory} AND ${toolKey}>$3 ORDER BY ${toolKey} LIMIT 26`, [
				session.group_id,
				session.id,
				cursor,
			])
		).rows;
		const page = [];
		for (const row of rows) {
			const tool = {
				toolId: row.tool_id,
				deviceLabel: row.label,
				name: row.name,
				description: row.description,
				parameters: row.parameters,
			};
			if (page.length === 25 || Buffer.byteLength(JSON.stringify([...page, tool])) > 30_000) break;
			page.push(tool);
		}
		return {
			success: true,
			output: JSON.stringify({ tools: page, nextCursor: rows.length > page.length ? page.at(-1)?.toolId : null }),
		};
	}

	async function invoke(session: Session, args: Record<string, unknown>): Promise<ToolResult> {
		const { toolId, arguments: input } = args;
		if (typeof toolId !== "string" || !jsonObject.safeParse(input).success) return failed("Invalid tool arguments");
		const tool = (
			await pool.query<ToolRoute>(`${toolDirectory} AND ${toolKey}=$3`, [session.group_id, session.id, toolId])
		).rows[0];
		return execute(session, tool, input as Record<string, unknown>);
	}

	function functionName(tool: ToolRoute) {
		const fingerprint = digest(
			JSON.stringify(
				tool.local_scope
					? [tool.fingerprint, tool.connection_bound, "session-scoped"]
					: [tool.fingerprint, tool.connection_bound],
			),
		).slice(0, 12);
		const label = tool.name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 14);
		return `d_${tool.device_id.replaceAll("-", "")}_${fingerprint}_${label}`;
	}

	async function functions(session: Session): Promise<DeviceFunction[]> {
		const { rows } = await pool.query<ToolRoute>(`${toolDirectory} ORDER BY ${toolKey} LIMIT 32`, [
			session.group_id,
			session.id,
		]);
		const exposed: DeviceFunction[] = [];
		for (const row of rows) {
			const definition = {
				type: "function" as const,
				name: functionName(row),
				parameters: row.parameters,
				description: `[${row.label}] ${row.name} · ${row.description}`,
			};
			if (Buffer.byteLength(definition.description) > 1024) continue;
			if (Buffer.byteLength(JSON.stringify([...exposed, definition])) > 1_000_000) break;
			exposed.push(definition);
		}
		return exposed;
	}

	async function invokeFunction(session: Session, action: FunctionAction): Promise<ToolResult> {
		const device = /^d_([0-9a-f]{32})_[0-9a-f]{12}_[A-Za-z0-9_-]+$/.exec(action.name)?.[1];
		if (!device) return failed("Unknown device function");
		const deviceId = device.replace(/^(........)(....)(....)(....)(............)$/, "$1-$2-$3-$4-$5");
		const { rows } = await pool.query<ToolRoute>(`${toolDirectory} AND d.id=$3`, [
			session.group_id,
			session.id,
			deviceId,
		]);
		return execute(
			session,
			rows.find((row) => functionName(row) === action.name),
			action.arguments,
			action,
		);
	}

	async function execute(
		session: Session,
		tool: ToolRoute | undefined,
		input: Record<string, unknown>,
		action?: FunctionAction,
	): Promise<ToolResult> {
		if (!tool || !validateTool(tool)(input) || Buffer.byteLength(JSON.stringify(input)) > 48_000) {
			return failed("Tool unavailable or invalid arguments");
		}
		const invocationId = randomUUID();
		const done = Promise.withResolvers<ToolResult>();
		const timer = setTimeout(() => done.resolve(failed("Tool timed out; execution outcome may be unknown")), 120_000);
		active.set(invocationId, { args: input, finish: done.resolve });
		try {
			await pool.query(
				`INSERT INTO collaboration_invocations(id,session_id,turn_id,call_id,device_id,tool_name,status,tool_fingerprint,mcp_node,target_generation,local_scope)
				VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
				[
					invocationId,
					session.id,
					action?.turn_id ?? invocationId,
					action?.call_id ?? invocationId,
					tool.device_id,
					tool.name,
					initialStatus(tool, input),
					tool.fingerprint,
					node,
					tool.connection_bound ? tool.generation : null,
					tool.local_scope,
				],
			);
			return await waitForResult(invocationId, done.promise, tool.connection_bound);
		} finally {
			clearTimeout(timer);
			active.delete(invocationId);
			await pool.query(
				`UPDATE collaboration_invocations SET status='failed',error=COALESCE(error,'Tool execution outcome unknown')
				WHERE id=$1 AND status IN ('waiting_preview','preview_sent','waiting_approval','queued','delivered','submitting') AND deadline<=now()`,
				[invocationId],
			);
		}
	}

	async function waitForResult(id: string, result: Promise<ToolResult>, connectionBound: boolean) {
		while (!closing.signal.aborted) {
			const received = await Promise.race([result, delay(350)]);
			if (received) return received;
			if (connectionBound) {
				await pool.query(
					`UPDATE collaboration_invocations i SET status='failed',error='Device disconnected before tool execution'
					FROM collaboration_devices d WHERE i.id=$1 AND i.device_id=d.id AND i.status IN ('waiting_preview','preview_sent','waiting_approval','queued')
					AND (i.target_generation<>d.generation OR d.online_until<=now() OR d.revoked OR NOT EXISTS (
						SELECT 1 FROM collaboration_tools t WHERE t.device_id=d.id AND t.name=i.tool_name
						AND t.generation=d.generation AND t.fingerprint=i.tool_fingerprint AND ${sameLocalScope}
					))`,
					[id],
				);
			}
			const row = (
				await pool.query<{ status: string; error: string | null }>(
					"SELECT status,error FROM collaboration_invocations WHERE id=$1",
					[id],
				)
			).rows[0];
			if (row?.status === "failed") return failed(row.error ?? "Tool failed");
		}
		return failed("Tool execution interrupted; outcome may be unknown");
	}

	function attach(app: Hono) {
		if (!secret) return;
		app.get("/v1/mcp", (c) => c.body(null, 405));
		app.post("/v1/mcp", handle);
	}

	async function handle(c: Context) {
		const origin = c.req.header("Origin");
		if (origin && !origins.has(origin)) return c.body(null, 403);
		const parsed = requestSchema.safeParse(await c.req.json().catch(() => undefined));
		if (!parsed.success)
			return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }, 400);
		const { id, method, params } = parsed.data;
		if (id === undefined) return c.body(null, 202);
		const reply = (result: unknown) => c.json({ jsonrpc: "2.0", id, result });
		if (method === "initialize") return reply(initialize(params?.protocolVersion));
		if (method === "ping") return reply({});
		if (method === "tools/list") return reply({ tools });
		if (method !== "tools/call")
			return c.json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
		return handleToolCall(c, id, params);
	}

	async function handleToolCall(c: Context, id: string | number, params: unknown) {
		const session = await authenticate(c.req.header("X-Collab-Session"));
		if (!session) return c.json({ jsonrpc: "2.0", id, error: { code: -32001, message: "Session access denied" } }, 403);
		const args = callSchema.safeParse(params);
		const outcome = args.success ? await callTool(session, args.data) : failed("Invalid tool call");
		const text = outcome.success ? (outcome.output ?? "") : (outcome.error ?? "Tool failed");
		return c.json({ jsonrpc: "2.0", id, result: { isError: !outcome.success, content: [{ type: "text", text }] } });
	}

	async function callTool(session: Session, call: z.infer<typeof callSchema>) {
		switch (call.name) {
			case "list_device_tools":
				return list(session, call.arguments.after);
			case "invoke_device_tool":
				return invoke(session, call.arguments);
			default:
				return failed("Unknown tool");
		}
	}

	return {
		start,
		attach,
		token,
		functions,
		invokeFunction,
		async review(nodeId: string | null, id: string) {
			const value = await rpc(nodeId, { type: "review", invocation: id });
			return z
				.object({ arguments: jsonObject, preview: z.object({ command: z.string(), cwd: z.string() }).optional() })
				.safeParse(value).data;
		},
		async preview(nodeId: string | null, id: string, preview: BashPreview) {
			return (await rpc(nodeId, { type: "preview", invocation: id, preview })) === true;
		},
		async args(nodeId: string | null, id: string) {
			const value = jsonObject.safeParse(await rpc(nodeId, { type: "args", invocation: id }));
			return value.success ? value.data : undefined;
		},
		async complete(nodeId: string | null, id: string, result: ToolResult) {
			return (await rpc(nodeId, { type: "result", invocation: id, result: resultSchema.parse(result) })) === true;
		},
		async close() {
			closing.abort();
			for (const call of active.values()) call.finish(failed("Tool execution interrupted; outcome may be unknown"));
			for (const entry of fragments.values()) clearTimeout(entry.timer);
			await listener;
		},
	};
}

export type ToolBridge = ReturnType<typeof createToolBridge>;
