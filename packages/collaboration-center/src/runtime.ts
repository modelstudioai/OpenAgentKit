import type { Server } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import type { Pool } from "pg";
import { WebSocket, WebSocketServer } from "ws";
import * as z from "zod";
import { CenterError, type createCoordinator } from "./coordinator.js";
import type { ToolResult } from "./managed-agents-api.js";
import { type BashPreview, type Device, digest, type Invocation, sameLocalScope, transaction } from "./store.js";

import { type ToolBridge, validateTool } from "./tool-bridge.js";

export const uuid = z.uuid();
export const deviceToken = z.string().regex(/^cd_[a-f0-9]{64}$/);
export const toolName = z.string().regex(/^[a-zA-Z0-9_.:-]{1,64}$/);
const localScope = z.object({ sessionId: uuid, grantId: uuid, workspace: z.string().trim().min(1).max(4096) });
const localNames = new Set(["local_read", "local_glob", "local_grep", "local_write", "local_edit", "local_bash"]);
const consequential = new Set(["local_write", "local_edit", "local_bash"]);
const toolSpec = z.object({
	name: toolName,
	description: z.string().trim().min(1).max(256),
	parameters: z.looseObject({ type: z.literal("object") }),
	approval: z.boolean().default(true),
	connectionBound: z.boolean().default(false),
	localScopes: z.array(localScope).min(1).max(100).optional(),
});
type Registration = z.infer<typeof toolSpec>;

function registrationScopes(tool: Registration) {
	validateTool(tool);
	if (!tool.localScopes) return null;
	const scopes = Object.fromEntries(
		tool.localScopes.map(({ sessionId, grantId, workspace }) => [sessionId, { grantId, workspace }]),
	);
	if (
		!tool.connectionBound ||
		!localNames.has(tool.name) ||
		(consequential.has(tool.name) && !tool.approval) ||
		Object.keys(scopes).length !== tool.localScopes.length
	)
		throw new CenterError(400, "invalid_local_scopes");
	return scopes;
}
type Coordinator = ReturnType<typeof createCoordinator>;

const authFrame = z.object({ type: z.literal("authenticate"), token: deviceToken });
const frames = z.discriminatedUnion("type", [
	z.object({ type: z.literal("session.subscribe"), sessionId: uuid }),
	z.object({
		type: z.literal("tool.preview.result"),
		invocationId: uuid,
		preview: z.object({ command: z.string().min(1).max(16_384), cwd: z.string().min(1).max(4096) }).optional(),
		error: z.string().max(2_000).optional(),
	}),
	z.object({ type: z.literal("session.unsubscribe"), sessionId: uuid }),
	z.object({ type: z.literal("tools.replace"), tools: z.array(toolSpec).max(25) }),
	z.object({
		type: z.literal("tool.result"),
		invocationId: uuid,
		success: z.boolean(),
		output: z.string().max(30_000).optional(),
		error: z.string().max(2_000).optional(),
	}),
]);

export async function authenticateDevice(pool: Pool, token: string) {
	if (!deviceToken.safeParse(token).success) throw new CenterError(401, "invalid_device_token");
	const device = (
		await pool.query<Device>(
			"SELECT id,group_id,label,scopes,generation FROM collaboration_devices WHERE token_hash=$1 AND NOT revoked",
			[digest(token)],
		)
	).rows[0];
	if (!device) throw new CenterError(401, "invalid_device_token");
	return device;
}

export function requireScope(device: Device, scope: string) {
	if (!device.scopes.includes(scope)) throw new CenterError(403, "scope_denied");
}

interface Peer {
	socket: WebSocket;
	device: Device;
	subscriptions: Map<string, { version: number; epoch: number }>;
}

export function attachRuntime(
	server: Server,
	pool: Pool,
	coordinator: Coordinator,
	bridge: ToolBridge,
	options: { origins: Set<string>; interval: number },
) {
	const wss = new WebSocketServer({ noServer: true, maxPayload: 65_536 });
	const peers = new Set<Peer>();
	const shutdown = new AbortController();
	const send = (peer: Peer, payload: object) => {
		if (peer.socket.readyState !== WebSocket.OPEN) return;
		if (peer.socket.bufferedAmount > 256_000) peer.socket.close(1013, "Reconnect and reload history");
		else peer.socket.send(JSON.stringify(payload));
	};

	server.on("upgrade", (request, socket, head) => {
		if (request.url !== "/v1/runtime" || (request.headers.origin && !options.origins.has(request.headers.origin))) {
			socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
			return;
		}
		wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request));
	});

	async function submit(peer: Peer, id: string, result: ToolResult) {
		requireScope(peer.device, "tools");
		const hash = digest(JSON.stringify(result));
		const job = await transaction(pool, async (db) => {
			const invocation = (
				await db.query<Invocation & { result_hash: string | null }>(
					`SELECT i.* FROM collaboration_invocations i
				 JOIN collaboration_devices d ON d.id=i.device_id
				 WHERE i.id=$1 AND i.device_id=$2 AND NOT d.revoked AND d.generation=$3
				 FOR UPDATE OF i,d`,
					[id, peer.device.id, peer.device.generation],
				)
			).rows[0];
			if (!invocation) throw new CenterError(404, "invocation_not_found");
			if (invocation.result_hash && invocation.result_hash !== hash) throw new CenterError(409, "result_conflict");
			if (invocation.status === "returned" && invocation.result_hash) return undefined;
			if (!["delivered", "submitting"].includes(invocation.status))
				throw new CenterError(409, "invocation_not_pending");
			await db.query("UPDATE collaboration_invocations SET status='submitting',result_hash=$2 WHERE id=$1", [id, hash]);
			return invocation;
		});
		if (!job) return;
		if (!(await bridge.complete(job.mcp_node, id, result))) throw new CenterError(409, "tool_request_ended");
		await pool.query("UPDATE collaboration_invocations SET status='returned' WHERE id=$1 AND status='submitting'", [
			id,
		]);
	}

	async function register(peer: Peer, tools: Registration[]) {
		const { device } = peer;
		requireScope(device, "tools");
		if (
			new Set(tools.map((tool) => tool.name)).size !== tools.length ||
			Buffer.byteLength(JSON.stringify(tools)) > 22_000
		)
			throw new CenterError(400, "invalid_tool_list");
		const registrations = tools.map((tool) => ({ tool, scopes: registrationScopes(tool) }));
		const sessions = new Set(registrations.flatMap(({ scopes }) => Object.keys(scopes ?? {})));
		await transaction(pool, async (db) => {
			const active = await db.query(
				"SELECT 1 FROM collaboration_devices WHERE id=$1 AND generation=$2 AND NOT revoked FOR UPDATE",
				[device.id, device.generation],
			);
			if (!active.rowCount) throw new CenterError(403, "device_revoked");
			if (sessions.size) {
				const visible = await db.query(
					"SELECT id FROM collaboration_sessions WHERE group_id=$1 AND id=ANY($2::uuid[])",
					[device.group_id, [...sessions]],
				);
				if (visible.rowCount !== sessions.size) throw new CenterError(403, "invalid_session_scope");
			}
			await db.query("DELETE FROM collaboration_tools WHERE device_id=$1", [device.id]);
			for (const { tool, scopes } of registrations) {
				await db.query(
					"INSERT INTO collaboration_tools(device_id,name,description,parameters,approval,generation,connection_bound,local_scopes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
					[
						device.id,
						tool.name,
						tool.description,
						JSON.stringify(tool.parameters),
						tool.approval,
						device.generation,
						tool.connectionBound,
						scopes,
					],
				);
			}
		});
		send(peer, { type: "tools.registered" });
	}

	async function subscribe(peer: Peer, sessionId: string) {
		const { device, subscriptions } = peer;
		requireScope(device, "chat");
		if (subscriptions.size >= 20 && !subscriptions.has(sessionId)) throw new CenterError(429, "subscription_limit");
		const session = await coordinator.find(sessionId, device.group_id);
		await coordinator.touch(session.id);
		subscriptions.set(session.id, { version: session.version, epoch: session.lease_epoch });
		send(peer, { type: "session.changed", sessionId: session.id, version: session.version, reset: true });
	}

	async function onFrame(peer: Peer, message: z.infer<typeof frames>) {
		switch (message.type) {
			case "tools.replace":
				return register(peer, message.tools);
			case "session.subscribe":
				return subscribe(peer, message.sessionId);
			case "session.unsubscribe":
				peer.subscriptions.delete(message.sessionId);
				send(peer, { type: "session.unsubscribed", sessionId: message.sessionId });
				return;
			case "tool.preview.result":
				await receivePreview(peer, message.invocationId, message.preview, message.error);
				send(peer, { type: "tool.preview.ack", invocationId: message.invocationId });
				return;
			case "tool.result":
				await submit(peer, message.invocationId, {
					success: message.success,
					output: message.output,
					error: message.error,
				});
				send(peer, { type: "tool.ack", invocationId: message.invocationId });
		}
	}

	async function connectPeer(socket: WebSocket, body: unknown): Promise<Peer | undefined> {
		const { token } = authFrame.parse(body);
		const device = (
			await pool.query<Device>(
				`UPDATE collaboration_devices SET generation=generation+1, online_until=now()+interval '25 seconds'
						 WHERE token_hash=$1 AND NOT revoked RETURNING id,group_id,label,scopes,generation`,
				[digest(token)],
			)
		).rows[0];
		if (!device) throw new CenterError(401, "invalid_device_token");

		if (socket.readyState !== WebSocket.OPEN) return;
		const peer: Peer = { socket, device, subscriptions: new Map() };
		peers.add(peer);
		send(peer, {
			type: "ready",
			protocol: "1",
			capabilities: ["connectionBoundTools", "sessionScopedLocalTools"],
			deviceId: device.id,
			groupId: device.group_id,
			scopes: device.scopes,
		});
		return peer;
	}

	function frameError(error: unknown) {
		if (error instanceof CenterError) return error.code;
		if (error instanceof z.ZodError || error instanceof SyntaxError) return "invalid_frame";
		return "request_failed";
	}

	wss.on("connection", (socket: WebSocket) => {
		let peer: Peer | undefined;
		let processing = false;
		let alive = true;
		const authTimeout = setTimeout(() => socket.close(1008, "Authenticate first"), 5_000);
		const heartbeat = setInterval(() => {
			if (!alive) return socket.terminate();
			alive = false;
			socket.ping();
		}, 10_000);
		socket.on("pong", () => {
			alive = true;
		});
		socket.on("error", () => socket.terminate());
		socket.on("close", () => {
			clearTimeout(authTimeout);
			clearInterval(heartbeat);
			if (!peer) return;
			peers.delete(peer);
			void pool
				.query("UPDATE collaboration_devices SET online_until=now() WHERE id=$1 AND generation=$2", [
					peer.device.id,
					peer.device.generation,
				])
				.catch(() => {});
		});
		socket.on("message", async (payload, binary) => {
			if (processing || binary) return socket.close(1008, "Expected one JSON request at a time");
			processing = true;
			try {
				const body: unknown = JSON.parse(payload.toString());
				if (!peer) {
					peer = await connectPeer(socket, body);
					clearTimeout(authTimeout);
					return;
				}
				await onFrame(peer, frames.parse(body));
			} catch (error) {
				if (!peer) return socket.close(1008, "Invalid authentication");
				send(peer, { type: "error", code: frameError(error) });
			} finally {
				processing = false;
			}
		});
	});

	function updateSubscriptions(peer: Peer, sessions: Map<string, { version: number; lease_epoch: number }>) {
		for (const [id, cursor] of peer.subscriptions) {
			const latest = sessions.get(id);
			if (latest && (latest.version > cursor.version || latest.lease_epoch !== cursor.epoch)) {
				const reset = latest.lease_epoch !== cursor.epoch || latest.version > cursor.version + 1;
				peer.subscriptions.set(id, { version: latest.version, epoch: latest.lease_epoch });
				send(peer, { type: "session.changed", sessionId: id, version: latest.version, reset });
			}
		}
	}

	async function tick() {
		if (!peers.size) return;
		const ids = [...peers].map(({ device }) => device.id);
		const devices = new Map(
			(
				await pool.query<Device>(
					"SELECT id,group_id,label,scopes,generation FROM collaboration_devices WHERE id=ANY($1::uuid[]) AND NOT revoked",
					[ids],
				)
			).rows.map((device) => [device.id, device]),
		);
		const subscriptionIds = [...new Set([...peers].flatMap(({ subscriptions }) => [...subscriptions.keys()]))];
		const sessions = new Map(
			(
				await pool.query<{ id: string; version: number; lease_epoch: number }>(
					`UPDATE collaboration_sessions SET active_until=now()+interval '3 minutes'
			 WHERE id=ANY($1::uuid[]) RETURNING id,version,lease_epoch`,
					[subscriptionIds],
				)
			).rows.map((session) => [session.id, session]),
		);
		await pool.query(
			`UPDATE collaboration_devices d SET online_until=now()+interval '25 seconds'
		 FROM unnest($1::uuid[],$2::integer[]) p(id,generation)
		 WHERE d.id=p.id AND d.generation=p.generation AND NOT d.revoked
		 AND d.online_until<now()+interval '15 seconds'`,
			[ids, [...peers].map(({ device }) => device.generation)],
		);
		for (const peer of peers) {
			if (devices.get(peer.device.id)?.generation !== peer.device.generation) {
				peer.socket.close(1008, "Device revoked or replaced");
				continue;
			}
			updateSubscriptions(peer, sessions);
		}
	}

	async function receivePreview(peer: Peer, id: string, preview?: BashPreview, error?: string) {
		requireScope(peer.device, "tools");
		if (Boolean(preview) === (error !== undefined)) throw new CenterError(400, "invalid_preview");
		await transaction(pool, async (db) => {
			const result = await db.query<{ mcp_node: string }>(
				`SELECT i.mcp_node FROM collaboration_invocations i
				JOIN collaboration_devices d ON d.id=i.device_id JOIN collaboration_tools t ON t.device_id=d.id AND t.name=i.tool_name
				WHERE i.id=$1 AND i.device_id=$2 AND i.tool_name='local_bash' AND i.local_scope IS NOT NULL
				AND i.status='preview_sent' AND i.target_generation=$3 AND d.generation=$3 AND NOT d.revoked
				AND t.generation=$3 AND t.fingerprint=i.tool_fingerprint AND ${sameLocalScope} AND i.deadline>now()
				FOR UPDATE OF i`,
				[id, peer.device.id, peer.device.generation],
			);
			if (!result.rowCount) throw new CenterError(409, "preview_not_pending");
			if (preview && !(await bridge.preview(result.rows[0]!.mcp_node, id, preview)))
				throw new CenterError(409, "tool_request_ended");
			await db.query("UPDATE collaboration_invocations SET status=$2,error=$3 WHERE id=$1", [
				id,
				preview ? "waiting_approval" : "failed",
				preview ? null : "Could not verify the job to stop",
			]);
		});
	}

	async function jobArguments(peer: Peer, job: Invocation, receiptOnly: boolean) {
		// A scoped replay only requests an already saved receipt, even after a rebind.
		if (receiptOnly) return {};
		const args = await bridge.args(job.mcp_node, job.id);
		if (!args) return;
		const currentTool = (
			await pool.query<Registration>(
				"SELECT parameters FROM collaboration_tools WHERE device_id=$1 AND name=$2 AND generation=$3",
				[peer.device.id, job.tool_name, peer.device.generation],
			)
		).rows[0];
		if (currentTool && validateTool(currentTool)(args)) return args;
	}

	async function deliverJob(peer: Peer, job: Invocation) {
		const replay = job.status === "delivered" || job.status === "submitting";
		const receiptOnly = replay && job.local_scope !== null;
		const args = await jobArguments(peer, job, receiptOnly);
		if (!args) return;
		const preview = job.status === "waiting_preview";
		const claimed = await pool.query(
			`UPDATE collaboration_invocations i SET
				status=CASE i.status WHEN 'queued' THEN 'delivered' WHEN 'waiting_preview' THEN 'preview_sent' ELSE i.status END,
				delivered_generation=CASE WHEN i.status='waiting_preview' THEN NULL ELSE $2 END
				FROM collaboration_devices d WHERE i.id=$1 AND d.id=i.device_id AND d.generation=$2 AND NOT d.revoked
				AND i.status=$3 AND i.deadline>now() AND i.delivered_generation IS DISTINCT FROM $2
				AND ($4 OR EXISTS (SELECT 1 FROM collaboration_tools t WHERE t.device_id=d.id AND t.name=i.tool_name
					AND t.generation=$2 AND t.fingerprint=i.tool_fingerprint AND ${sameLocalScope}))
				AND (i.status IN ('delivered','submitting') OR i.target_generation IS NULL OR (i.target_generation=$2 AND d.online_until>now()))`,
			[job.id, peer.device.generation, job.status, receiptOnly],
		);
		if (claimed.rowCount)
			send(peer, {
				type: preview ? "tool.preview" : "tool.invoke",
				invocationId: job.id,
				name: job.tool_name,
				sessionId: job.session_id,
				turnId: job.turn_id,
				callId: job.call_id,
				arguments: args,
				replay,
				...(job.local_scope && {
					grantId: job.local_scope.grantId,
					approved: job.approved,
					expiresAt: job.deadline.toISOString(),
				}),
			});
	}

	async function deliver() {
		const devicePeers = new Map(
			[...peers].filter(({ device }) => device.scopes.includes("tools")).map((peer) => [peer.device.id, peer]),
		);
		if (!devicePeers.size) return;
		const jobs = (
			await pool.query<Invocation>(
				`SELECT i.* FROM collaboration_invocations i
			JOIN collaboration_devices d ON d.id=i.device_id
			WHERE i.mcp_node IS NOT NULL AND i.device_id=ANY($1::uuid[]) AND i.status IN ('waiting_preview','queued','delivered','submitting')
			AND NOT d.revoked AND i.delivered_generation IS DISTINCT FROM d.generation AND i.deadline>now()
			AND ((i.status IN ('delivered','submitting') AND i.local_scope IS NOT NULL) OR EXISTS (
				SELECT 1 FROM collaboration_tools t WHERE t.device_id=d.id AND t.name=i.tool_name AND t.generation=d.generation
				AND t.fingerprint=i.tool_fingerprint AND ${sameLocalScope})) ORDER BY i.deadline LIMIT 64`,
				[[...devicePeers.keys()]],
			)
		).rows;
		await Promise.allSettled(
			jobs.map(async (job) => {
				if (shutdown.signal.aborted || !job.device_id) return;
				const peer = devicePeers.get(job.device_id);
				if (peer?.socket.readyState === WebSocket.OPEN) await deliverJob(peer, job);
			}),
		);
	}

	function broadcastDelta(payload: string) {
		let frame: { sessionId: string; epoch: number; event: object };
		try {
			frame = JSON.parse(payload);
		} catch {
			return;
		}
		for (const peer of peers) {
			if (peer.subscriptions.get(frame.sessionId)?.epoch !== frame.epoch) continue;
			send(peer, { type: "session.delta", sessionId: frame.sessionId, event: frame.event });
		}
	}

	const listener = (async () => {
		while (!shutdown.signal.aborted) {
			const db = await pool.connect().catch(() => undefined);
			if (db) {
				const disconnected = new AbortController();
				db.on("error", () => disconnected.abort());
				db.on("notification", ({ payload }) => {
					if (payload) broadcastDelta(payload);
				});
				try {
					await db.query("LISTEN collaboration_delta");
					await delay(2 ** 31 - 1, undefined, { signal: AbortSignal.any([shutdown.signal, disconnected.signal]) });
				} catch {
					// Durable version polling continues during listener reconnection.
				} finally {
					db.release(true);
				}
			}
			await delay(options.interval, undefined, { signal: shutdown.signal }).catch(() => {});
		}
	})();
	const loops = [tick, deliver].map(async (work) => {
		while (!shutdown.signal.aborted) {
			await work().catch(() => {});
			await delay(options.interval, undefined, { signal: shutdown.signal }).catch(() => {});
		}
	});
	return async () => {
		shutdown.abort();
		for (const socket of wss.clients) socket.terminate();
		await Promise.all([...loops, listener]);
		wss.close();
	};
}
