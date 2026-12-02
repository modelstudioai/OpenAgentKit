import { randomBytes, randomUUID } from "node:crypto";
import { Server } from "node:http";
import { serve } from "@hono/node-server";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import * as z from "zod";
import { CenterError, createCoordinator } from "./coordinator.js";
import { type AgentsApi, UpstreamError } from "./managed-agents-api.js";
import { attachRuntime, authenticateDevice, requireScope, uuid } from "./runtime.js";
import { createPool, digest, type Invocation, migrate, sameLocalScope, transaction } from "./store.js";

import { createToolBridge } from "./tool-bridge.js";

export { type AgentsApi, createAgentsApi } from "./managed-agents-api.js";
export { createOpenAiAgentsApi } from "./openai-agents-api.js";

export interface CollaborationConfig {
	databaseUrl: string;
	agents: AgentsApi;
	authenticateUser: (bearerToken: string) => Promise<string | null>;
	origins?: string[];
	pollIntervalMs?: number;
	mcpSessionSecret?: string;
}

const bearer = (context: Context) => {
	const value = context.req.header("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
	if (!value || value.length > 16_384) throw new CenterError(401, "authentication_required");
	return value;
};
const id = (context: Context, key: string) => uuid.parse(context.req.param(key));
const inviteCode = z.string().regex(/^[a-f0-9]{48}$/);
const label = z.string().trim().min(1).max(100);

export async function createCollaborationCenter(config: CollaborationConfig) {
	if (config.mcpSessionSecret !== undefined && Buffer.byteLength(config.mcpSessionSecret) < 32) {
		throw new Error("MCP session secret must be at least 32 bytes");
	}
	const pool = createPool(config.databaseUrl);
	pool.on("error", () => {
		process.stderr.write("Collaboration database connection lost\n");
	});
	try {
		await migrate(pool);
	} catch (error) {
		await pool.end();
		throw error;
	}
	const interval = config.pollIntervalMs ?? 500;
	const app = new Hono();
	const origins = new Set(config.origins ?? []);
	const bridge = createToolBridge(pool, config.mcpSessionSecret, origins, config.agents.kind === "agents-api");
	const coordinator = createCoordinator(pool, config.agents, interval, bridge);
	app.use("*", async (context, next) => {
		await next();
		context.header("Cache-Control", "no-store");
	});
	app.use(
		"/v1/*",
		cors({
			origin: (origin) => (origins.has(origin) ? origin : undefined),
			allowHeaders: ["Authorization", "Content-Type"],
		}),
	);
	app.use(
		"/v1/*",
		bodyLimit({
			maxSize: 65_536,
			onError: (context) => context.json({ error: { code: "payload_too_large" } }, 413),
		}),
	);
	app.onError((error, context) => {
		if (error instanceof CenterError) {
			context.status(error.status as 400 | 401 | 403 | 404 | 409 | 429 | 502 | 503);
			return context.json({ error: { code: error.code } });
		}
		if (error instanceof z.ZodError || error instanceof SyntaxError) {
			return context.json({ error: { code: "invalid_request" } }, 400);
		}
		if (error instanceof UpstreamError) {
			if (error.status === 409) return context.json({ error: { code: "upstream_conflict" } }, 409);
			return context.json({ error: { code: "upstream_error" } }, 502);
		}
		return context.json({ error: { code: "request_failed" } }, 502);
	});
	app.get("/healthz", (c) => c.json({ data: { status: "ok" } }));
	app.get("/readyz", async (c) => {
		await pool.query("SELECT 1");
		return c.json({ data: { status: "ready" } });
	});

	bridge.attach(app);

	async function user(c: Context) {
		const subject = await config.authenticateUser(bearer(c));
		if (!subject || subject.length > 512) throw new CenterError(401, "invalid_user_token");
		return subject;
	}
	async function owned(c: Context) {
		const actor = await user(c);
		const groupId = id(c, "groupId");
		const found = await pool.query("SELECT 1 FROM collaboration_groups WHERE owner=$1 AND id=$2", [actor, groupId]);
		if (!found.rowCount) throw new CenterError(404, "group_not_found");
		return { actor, groupId };
	}

	const paths: Record<string, Record<string, object>> = {};
	function route(
		method: "GET" | "POST" | "DELETE",
		path: string,
		auth: "user" | "device" | "public",
		summary: string,
		body: z.ZodType | null,
		handler: (c: Context) => Promise<Response>,
		responseData?: z.ZodType,
	) {
		const template = path.replace(/:(\w+)/g, "{$1}");
		const parameters = [...template.matchAll(/\{(\w+)\}/g)].map((match) => ({
			name: match[1],
			in: "path",
			required: true,
			schema: { type: "string", format: "uuid" },
		}));
		paths[template] ??= {};
		paths[template][method.toLowerCase()] = {
			summary,
			parameters,
			security: auth === "public" ? [] : [{ [auth]: [] }],
			...(body && {
				requestBody: {
					required: true,
					content: { "application/json": { schema: z.toJSONSchema(body, { io: "input" }) } },
				},
			}),
			responses: {
				"2XX": {
					description: "Success",
					...(responseData && {
						content: { "application/json": { schema: z.toJSONSchema(z.object({ data: responseData })) } },
					}),
				},
				default: { description: "Error" },
			},
		};
		app.on(method, path, handler);
	}

	const groupBody = z.object({ name: label });
	const inviteBody = z.object({
		scopes: z
			.array(z.enum(["chat", "tools"]))
			.min(1)
			.max(2),
	});
	const pairBody = z.object({ code: inviteCode, label });
	const commandBody = z.object({ commandId: uuid, text: z.string().trim().min(1).max(30_000) });
	const cancelBody = commandBody.pick({ commandId: true });
	const approvalBody = z.object({ allow: z.boolean() });
	const invocationSummary = z.object({
		id: uuid,
		session_id: uuid,
		turn_id: z.string(),
		call_id: z.string(),
		device_id: uuid.nullable(),
		tool_name: z.string(),
		status: z.string(),
		deadline: z.iso.datetime(),
	});
	const invocationDetail = invocationSummary.extend({
		arguments: z.record(z.string(), z.unknown()).nullable(),
		workspace: z.string().optional(),
		preview: z.object({ command: z.string(), cwd: z.string() }).optional(),
	});

	route("GET", "/v1/admin/groups", "user", "List own groups", null, async (c) => {
		const actor = await user(c);
		return c.json({
			data: (await pool.query("SELECT id,name FROM collaboration_groups WHERE owner=$1 ORDER BY name", [actor])).rows,
		});
	});
	route("POST", "/v1/admin/groups", "user", "Create a device group", groupBody, async (c) => {
		const actor = await user(c);
		const body = groupBody.parse(await c.req.json());
		const groupId = randomUUID();
		await pool.query("INSERT INTO collaboration_groups VALUES ($1,$2,$3)", [groupId, actor, body.name]);
		return c.json({ data: { id: groupId, name: body.name } }, 201);
	});
	route("POST", "/v1/admin/groups/:groupId/invites", "user", "Create one-time pairing code", inviteBody, async (c) => {
		const { actor, groupId } = await owned(c);
		const { scopes } = inviteBody.parse(await c.req.json());
		const code = randomBytes(24).toString("hex");
		await transaction(pool, async (db) => {
			await db.query("DELETE FROM collaboration_invites WHERE group_id=$1 AND expires_at<=now()", [groupId]);
			await db.query("INSERT INTO collaboration_invites VALUES ($1,$2,$3,now()+interval '5 minutes')", [
				digest(code),
				groupId,
				[...new Set(scopes)],
			]);
			await db.query(
				"INSERT INTO collaboration_audit(group_id,actor,operation,target) VALUES ($1,$2,'invite.created',$1::uuid::text)",
				[groupId, actor],
			);
		});
		return c.json({ data: { code, expiresIn: 300 } }, 201);
	});
	route("GET", "/v1/admin/groups/:groupId/devices", "user", "List group devices and presence", null, async (c) => {
		const { groupId } = await owned(c);
		return c.json({
			data: (
				await pool.query(
					"SELECT id,label,scopes,online_until>now() AS online FROM collaboration_devices WHERE group_id=$1 AND NOT revoked",
					[groupId],
				)
			).rows,
		});
	});
	route("DELETE", "/v1/admin/groups/:groupId/devices/:deviceId", "user", "Revoke a group device", null, async (c) => {
		const { actor, groupId } = await owned(c);
		const deviceId = id(c, "deviceId");
		await transaction(pool, async (db) => {
			const result = await db.query(
				"UPDATE collaboration_devices SET revoked=true,online_until=now() WHERE id=$1 AND group_id=$2 AND NOT revoked",
				[deviceId, groupId],
			);
			if (!result.rowCount) return;
			await db.query(
				`UPDATE collaboration_invocations SET status='failed',
				error=CASE WHEN delivered_generation IS NULL THEN 'Device revoked' ELSE 'Device revoked; execution outcome unknown' END
				WHERE device_id=$1 AND status IN ('waiting_preview','preview_sent','waiting_approval','queued','delivered')`,
				[deviceId],
			);
			await db.query("DELETE FROM collaboration_tools WHERE device_id=$1", [deviceId]);
			await db.query(
				"INSERT INTO collaboration_audit(group_id,actor,operation,target) VALUES ($1,$2,'device.revoked',$3)",
				[groupId, actor, deviceId],
			);
		});
		return c.body(null, 204);
	});
	route(
		"GET",
		"/v1/admin/groups/:groupId/invocations",
		"user",
		"List recent device calls",
		null,
		async (c) => {
			const { groupId } = await owned(c);
			return c.json({
				data: (
					await pool.query<Invocation>(
						`SELECT i.id,i.session_id,i.turn_id,i.call_id,i.device_id,i.tool_name,i.status,i.deadline
			FROM collaboration_invocations i JOIN collaboration_sessions s ON s.id=i.session_id
			WHERE s.group_id=$1 ORDER BY i.deadline DESC LIMIT 100`,
						[groupId],
					)
				).rows,
			});
		},
		z.array(invocationSummary),
	);
	route(
		"GET",
		"/v1/admin/groups/:groupId/invocations/:invocationId",
		"user",
		"Inspect a tool call before approval",
		null,
		async (c) => {
			const { groupId } = await owned(c);
			const job = (
				await pool.query<Invocation>(
					`SELECT i.id,i.session_id,i.status,i.tool_name,i.device_id,i.turn_id,i.call_id,i.deadline,i.mcp_node,i.local_scope
			FROM collaboration_invocations i JOIN collaboration_sessions s ON s.id=i.session_id
			WHERE i.id=$1 AND s.group_id=$2`,
					[id(c, "invocationId"), groupId],
				)
			).rows[0];
			if (!job) throw new CenterError(404, "invocation_not_found");
			// Generic requests may belong to a center running the previous RPC protocol.
			const review = job.local_scope
				? await bridge.review(job.mcp_node, job.id)
				: { arguments: await bridge.args(job.mcp_node, job.id), preview: undefined };
			return c.json({
				data: {
					...job,
					mcp_node: undefined,
					local_scope: undefined,
					workspace: job.local_scope?.workspace,
					arguments: review?.arguments ?? null,
					...(review?.preview && { preview: review.preview }),
				},
			});
		},
		invocationDetail,
	);

	route(
		"POST",
		"/v1/admin/groups/:groupId/invocations/:invocationId/approval",
		"user",
		"Approve or deny a pending device call",
		approvalBody,
		async (c) => {
			const { actor, groupId } = await owned(c);
			const invocationId = id(c, "invocationId");
			const { allow } = approvalBody.parse(await c.req.json());
			await transaction(pool, async (db) => {
				const updated = await db.query(
					`UPDATE collaboration_invocations i SET status=$3,error=$4,approved=$5 FROM collaboration_sessions s
				WHERE i.id=$1 AND s.id=i.session_id AND s.group_id=$2 AND i.status='waiting_approval' AND i.deadline>now()
						AND (NOT $5 OR i.target_generation IS NULL OR EXISTS (
							SELECT 1 FROM collaboration_tools t JOIN collaboration_devices d ON d.id=t.device_id
							WHERE d.id=i.device_id AND d.generation=i.target_generation AND NOT d.revoked AND d.online_until>now()
							AND t.name=i.tool_name AND t.generation=d.generation AND t.fingerprint=i.tool_fingerprint AND ${sameLocalScope}
						))`,
					[invocationId, groupId, allow ? "queued" : "failed", allow ? null : "User denied tool execution", allow],
				);
				if (!updated.rowCount) throw new CenterError(409, "approval_not_pending");
				await db.query("INSERT INTO collaboration_audit(group_id,actor,operation,target) VALUES ($1,$2,$3,$4)", [
					groupId,
					actor,
					allow ? "tool.approved" : "tool.denied",
					invocationId,
				]);
			});
			return c.body(null, 204);
		},
	);
	route("GET", "/v1/admin/groups/:groupId/audit", "user", "List recent group audit records", null, async (c) => {
		const { groupId } = await owned(c);
		return c.json({
			data: (
				await pool.query(
					"SELECT id,actor,operation,target,at FROM collaboration_audit WHERE group_id=$1 ORDER BY id DESC LIMIT 100",
					[groupId],
				)
			).rows,
		});
	});

	route("POST", "/v1/pair", "public", "Exchange pairing code for a device credential", pairBody, async (c) => {
		const { label, code } = pairBody.parse(await c.req.json());
		const token = `cd_${randomBytes(32).toString("hex")}`;
		const deviceId = randomUUID();
		const invite = await transaction(pool, async (db) => {
			const row = (
				await db.query<{ group_id: string; scopes: string[] }>(
					"DELETE FROM collaboration_invites WHERE hash=$1 AND expires_at>now() RETURNING group_id,scopes",
					[digest(code)],
				)
			).rows[0];
			if (!row) throw new CenterError(404, "invite_invalid_or_expired");
			await db.query("INSERT INTO collaboration_devices(id,group_id,label,scopes,token_hash) VALUES ($1,$2,$3,$4,$5)", [
				deviceId,
				row.group_id,
				label,
				row.scopes,
				digest(token),
			]);
			await db.query(
				"INSERT INTO collaboration_audit(group_id,actor,operation,target) VALUES ($1,$2,'device.paired',$2)",
				[row.group_id, deviceId],
			);
			return row;
		});
		return c.json({ data: { deviceId, groupId: invite.group_id, scopes: invite.scopes, token } }, 201);
	});

	async function chat(c: Context) {
		const device = await authenticateDevice(pool, bearer(c));
		requireScope(device, "chat");
		return device;
	}
	route("GET", "/v1/sessions", "device", "List group sessions", null, async (c) => {
		const device = await chat(c);
		return c.json({
			data: (
				await pool.query(
					'SELECT id,remote_id AS "remoteId",version,creating FROM collaboration_sessions WHERE group_id=$1 ORDER BY active_until DESC LIMIT 100',
					[device.group_id],
				)
			).rows,
		});
	});
	route("POST", "/v1/sessions", "device", "Create a local session draft", null, async (c) => {
		const device = await chat(c);
		const sessionId = randomUUID();
		await pool.query("INSERT INTO collaboration_sessions(id,group_id) VALUES ($1,$2)", [sessionId, device.group_id]);
		return c.json({ data: { id: sessionId, remoteId: null, version: 0 } }, 201);
	});
	route("GET", "/v1/sessions/:sessionId", "device", "Read current session snapshot", null, async (c) => {
		const device = await chat(c);
		const session = await coordinator.find(id(c, "sessionId"), device.group_id);
		const remote = session.remote_id ? await config.agents.get(session.remote_id) : null;
		return c.json({
			data: {
				id: session.id,
				remoteId: session.remote_id,
				version: session.version,
				status: remote?.status ?? (session.creating ? "creating" : "draft"),
			},
		});
	});
	route("GET", "/v1/sessions/:sessionId/items", "device", "Read history from Agents API", null, async (c) => {
		const device = await chat(c);
		const session = await coordinator.find(id(c, "sessionId"), device.group_id);
		return c.json({
			data: session.remote_id
				? await config.agents.items(session.remote_id, new URL(c.req.url).searchParams)
				: { data: [] },
		});
	});
	route(
		"POST",
		"/v1/sessions/:sessionId/messages",
		"device",
		"Send a message with a stable command ID",
		commandBody,
		async (c) => {
			const device = await chat(c);
			const session = await coordinator.find(id(c, "sessionId"), device.group_id);
			const command = commandBody.parse(await c.req.json());
			await coordinator.send(session, command.commandId, command.text);
			return c.json({ data: { accepted: true } }, 202);
		},
	);
	route("POST", "/v1/sessions/:sessionId/cancel", "device", "Cancel the current turn", cancelBody, async (c) => {
		const device = await chat(c);
		const session = await coordinator.find(id(c, "sessionId"), device.group_id);
		const command = cancelBody.parse(await c.req.json());
		await coordinator.send(session, command.commandId, null);
		return c.json({ data: { accepted: true } }, 202);
	});

	route(
		"GET",
		"/v1/sessions/:sessionId/commands/:commandId",
		"device",
		"Read command acceptance status",
		null,
		async (c) => {
			const device = await chat(c);
			const session = await coordinator.find(id(c, "sessionId"), device.group_id);
			const command = (
				await pool.query<{ status: string }>(
					"SELECT status FROM collaboration_commands WHERE session_id=$1 AND id=$2",
					[session.id, id(c, "commandId")],
				)
			).rows[0];
			if (!command) throw new CenterError(404, "command_not_found");
			return c.json({ data: { status: command.status } });
		},
	);

	app.get("/v1/openapi.json", (c) =>
		c.json({
			openapi: "3.1.0",
			info: { title: "OpenAgentKit Collaboration Center", version: "1.0.0" },
			paths,
			components: {
				securitySchemes: {
					user: { type: "http", scheme: "bearer", description: "User access token" },
					device: { type: "http", scheme: "bearer", description: "Paired device credential" },
				},
			},
		}),
	);
	let close: (() => Promise<void>) | undefined;
	let closed = false;
	return {
		instanceId: coordinator.nodeId,
		listen(options: { port: number; hostname?: string }) {
			if (close || closed) throw new Error("Collaboration center cannot be started twice");
			const server = serve({ fetch: app.fetch, ...options });
			if (!(server instanceof Server)) throw new Error("Expected HTTP/1.1 server");
			const stopRuntime = attachRuntime(server, pool, coordinator, bridge, { origins, interval });
			bridge.start();
			coordinator.start();
			close = async () => {
				const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
				await Promise.all([stopRuntime(), coordinator.close(), bridge.close(), stopped]);
			};
			return server;
		},
		async close() {
			if (closed) return;
			closed = true;
			try {
				await close?.();
			} finally {
				await pool.end();
			}
		},
	};
}
