import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Pool } from "pg";
import { type AgentsApi, type FunctionAction, type RemoteSession, UpstreamError } from "./managed-agents-api.js";
import { digest, type Session, transaction } from "./store.js";
import type { ToolBridge } from "./tool-bridge.js";

export class CenterError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
	) {
		super(code);
	}
}

const active = "now() + interval '3 minutes'";
function needsSubmission(prior: { hash: string; status: string } | undefined, hash: string) {
	if (!prior) return true;
	if (prior.hash !== hash) throw new CenterError(409, "command_conflict");
	if (prior.status === "sending") throw new CenterError(409, "command_pending");
	if (prior.status === "rejected") throw new CenterError(409, "command_rejected");
	return prior.status !== "accepted";
}

function assertCommandAllowed(session: Session, cancel: boolean) {
	if (session.creating) throw new CenterError(409, "session_creation_pending");
	if (cancel && !session.remote_id) throw new CenterError(409, "session_not_started");
}

export function createCoordinator(pool: Pool, agents: AgentsApi, interval: number, bridge: ToolBridge) {
	const nodeId = randomUUID();
	const activeStreams = new Map<string, AbortController>();
	const activeActions = new Map<string, Promise<void>>();
	const openAi = agents.kind === "agents-api";
	const remotePrefix = openAi ? "sess_" : "sesn_";
	const shutdown = new AbortController();
	let task: Promise<void> | undefined;

	async function find(id: string, groupId: string) {
		const row = (
			await pool.query<Session>("SELECT * FROM collaboration_sessions WHERE id=$1 AND group_id=$2", [id, groupId])
		).rows[0];
		if (!row) throw new CenterError(404, "session_not_found");
		if (row.remote_id && !row.remote_id.startsWith(remotePrefix)) throw new CenterError(409, "legacy_session");
		return row;
	}

	async function touch(id: string) {
		await pool.query(`UPDATE collaboration_sessions SET active_until=${active} WHERE id=$1`, [id]);
	}

	async function waitForStream(session: Session) {
		await touch(session.id);
		const deadline = Date.now() + 10_000;
		do {
			const live = await pool.query(
				"SELECT 1 FROM collaboration_sessions WHERE id=$1 AND stream_ready AND lease_until>now()",
				[session.id],
			);
			if (live.rowCount) return;
			await delay(interval);
		} while (Date.now() < deadline);
		throw new CenterError(503, "stream_not_ready");
	}

	async function reserveCommand(sessionId: string, command: string, hash: string, cancel: boolean) {
		return transaction(pool, async (db) => {
			const session = (
				await db.query<Session>("SELECT * FROM collaboration_sessions WHERE id=$1 FOR UPDATE", [sessionId])
			).rows[0];
			if (!session) throw new CenterError(404, "session_not_found");
			const prior = (
				await db.query<{ hash: string; status: string }>(
					"SELECT hash,status FROM collaboration_commands WHERE session_id=$1 AND id=$2",
					[session.id, command],
				)
			).rows[0];
			if (!needsSubmission(prior, hash)) return undefined;
			assertCommandAllowed(session, cancel);
			await db.query("INSERT INTO collaboration_commands VALUES ($1,$2,$3,'pending') ON CONFLICT DO NOTHING", [
				session.id,
				command,
				hash,
			]);
			if (!session.remote_id) {
				await db.query("UPDATE collaboration_sessions SET creating=true WHERE id=$1", [session.id]);
			}
			return session;
		});
	}

	async function createRemoteSession(session: Session, command: string, text: string | null) {
		let requestStarted = false;
		try {
			const first = openAi && text !== null ? { text, functions: await bridge.functions(session) } : undefined;
			const authorization = bridge.token(session.id);
			requestStarted = true;
			const remote = await agents.create(authorization, first);
			await transaction(pool, async (db) => {
				await db.query(
					`UPDATE collaboration_sessions SET creating=false,remote_id=$2,active_until=${active},version=version+1 WHERE id=$1`,
					[session.id, remote.id],
				);
				if (first)
					await db.query("UPDATE collaboration_commands SET status='accepted' WHERE session_id=$1 AND id=$2", [
						session.id,
						command,
					]);
			});
			return remote.id;
		} catch (error) {
			if (!requestStarted || (error instanceof UpstreamError && error.rejected)) {
				await transaction(pool, async (db) => {
					await db.query("UPDATE collaboration_sessions SET creating=false WHERE id=$1", [session.id]);
					await db.query("UPDATE collaboration_commands SET status='rejected' WHERE session_id=$1 AND id=$2", [
						session.id,
						command,
					]);
				});
			}
			throw error;
		}
	}

	async function send(session: Session, command: string, text: string | null) {
		const hash = digest(text === null ? "cancel" : `message:${text}`);
		const reserved = await reserveCommand(session.id, command, hash, text === null);
		if (!reserved) return;
		const remoteId = reserved.remote_id ?? (await createRemoteSession(reserved, command, text));
		if (!reserved.remote_id && openAi) return;
		const claimed = await pool.query(
			"UPDATE collaboration_commands SET status='sending' WHERE session_id=$1 AND id=$2 AND status='pending'",
			[reserved.id, command],
		);
		if (!claimed.rowCount) throw new CenterError(409, "command_pending");
		try {
			await waitForStream(session);
		} catch (error) {
			// No upstream event was posted, so the same command can be tried again.
			await setCommandStatus(session.id, command, "pending");
			throw error;
		}
		await postCommand(reserved.id, remoteId, command, text);
	}

	async function postCommand(sessionId: string, remoteId: string, command: string, text: string | null) {
		try {
			if (text === null) await cancel(sessionId, remoteId);
			else await agents.send(remoteId, text, command);
			await setCommandStatus(sessionId, command, "accepted");
		} catch (error) {
			if (error instanceof UpstreamError && error.rejected) await setCommandStatus(sessionId, command, "rejected");
			throw error;
		}
	}

	async function cancel(sessionId: string, remoteId: string) {
		await agents.cancel(remoteId);
		await pool.query(
			`UPDATE collaboration_invocations SET status='failed',error=CASE WHEN delivered_generation IS NULL
			  THEN 'Session interrupted' ELSE 'Session interrupted; execution outcome may be unknown' END
			  WHERE session_id=$1 AND status IN ('waiting_preview','preview_sent','waiting_approval','queued','delivered')`,
			[sessionId],
		);
	}

	async function setCommandStatus(sessionId: string, command: string, status: string) {
		await pool.query("UPDATE collaboration_commands SET status=$3 WHERE session_id=$1 AND id=$2", [
			sessionId,
			command,
			status,
		]);
	}

	async function executeAction(session: Session, remote: RemoteSession, action: FunctionAction) {
		const submit = agents.submitToolResult;
		if (!submit || shutdown.signal.aborted) return;
		const ids = [session.id, action.turn_id, action.call_id];
		const claimed = await pool.query(
			`INSERT INTO collaboration_function_results(session_id,turn_id,call_id)
			  SELECT id,$2,$3 FROM collaboration_sessions
			  WHERE id=$1 AND lease_owner=$4 AND lease_epoch=$5 AND lease_until>now()
			  ON CONFLICT DO NOTHING`,
			[...ids, nodeId, session.lease_epoch],
		);
		const result = claimed.rowCount
			? remote.functionNames?.includes(action.name)
				? await bridge.invokeFunction(session, action)
				: { success: false, error: "Function is not registered in this session" }
			: { success: false, error: "Tool execution outcome unknown after relay restart" };
		if (shutdown.signal.aborted) return;
		const sending = await pool.query(
			`UPDATE collaboration_function_results SET submitting=true
			  WHERE session_id=$1 AND turn_id=$2 AND call_id=$3 AND NOT submitting AND ($4 OR deadline<=now())`,
			[...ids, Boolean(claimed.rowCount)],
		);
		if (sending.rowCount) await submit(remote.id, action, result);
	}

	function dispatchActions(session: Session, remote: RemoteSession) {
		for (const action of remote.actions ?? []) {
			const key = JSON.stringify([session.id, action.turn_id, action.call_id]);
			if (activeActions.has(key)) continue;
			const pending = executeAction(session, remote, action)
				.catch(() => {})
				.finally(() => activeActions.delete(key));
			activeActions.set(key, pending);
		}
	}

	async function observe(session: Session, signal: AbortSignal) {
		if (!session.remote_id) return;
		const remoteId = session.remote_id;
		const advance = async (ready: boolean) => {
			await pool.query(
				`UPDATE collaboration_sessions SET stream_ready=$4,version=version+1
				 WHERE id=$1 AND lease_owner=$2 AND lease_epoch=$3 AND lease_until>now()`,
				[session.id, nodeId, session.lease_epoch, ready],
			);
		};
		const consume = async () => {
			for await (const event of agents.watch(remoteId, signal, () => advance(true))) {
				const data = JSON.stringify({ sessionId: session.id, epoch: session.lease_epoch, event });
				if (Buffer.byteLength(data) < 7_800 && ["event_start", "event_delta"].includes(String(event.type))) {
					await pool.query(
						`SELECT pg_notify('collaboration_delta',$4) FROM collaboration_sessions
						 WHERE id=$1 AND lease_owner=$2 AND lease_epoch=$3 AND lease_until>now()`,
						[session.id, nodeId, session.lease_epoch, data],
					);
				} else {
					await advance(true);
				}
			}
		};
		async function refresh() {
			const remote = await agents.get(remoteId);
			const current = (
				await pool.query(
					"SELECT 1 FROM collaboration_sessions WHERE id=$1 AND lease_epoch=$2 AND lease_owner=$3 AND lease_until>now()",
					[session.id, session.lease_epoch, nodeId],
				)
			).rowCount;
			if (!current || signal.aborted) return undefined;
			if (remote.status === "running" || remote.status === "requires_action") await touch(session.id);
			if (remote.actions?.length) dispatchActions(session, remote);
			return remote;
		}
		const reconcile = async () => {
			let previousState: string | undefined;
			let recheckHistory = false;
			while (!signal.aborted) {
				const remote = await refresh();
				if (!remote) return;
				const state = JSON.stringify([remote.status, remote.revision]);
				const changed = state !== previousState;
				if (changed || recheckHistory) {
					await pool.query(
						"UPDATE collaboration_sessions SET version=version+1 WHERE id=$1 AND lease_owner=$2 AND lease_epoch=$3",
						[session.id, nodeId, session.lease_epoch],
					);
				}
				// The final Items can become visible after the Session status changes.
				recheckHistory = openAi && changed && (remote.status === "idle" || remote.status === "failed");
				previousState = state;
				await delay(Math.max(interval, 900), undefined, { signal });
			}
		};
		try {
			await Promise.race([consume(), reconcile()]);
		} finally {
			await advance(false);
		}
	}

	async function tick() {
		const owned = (
			await pool.query<Session>(
				`WITH candidates AS (
			 SELECT id FROM collaboration_sessions WHERE left(remote_id,5)=$2 AND active_until>now()
			 AND (lease_until<=now() OR lease_owner=$1)
			 ORDER BY (lease_owner=$1 AND lease_until>now()) DESC NULLS LAST, active_until DESC
			 LIMIT 32 FOR UPDATE SKIP LOCKED
			 )
			 UPDATE collaboration_sessions s SET lease_owner=$1,lease_until=now()+interval '8 seconds',
			 lease_epoch=CASE WHEN s.lease_owner=$1 AND s.lease_until>now() THEN lease_epoch ELSE lease_epoch+1 END,
			 stream_ready=CASE WHEN s.lease_owner=$1 AND s.lease_until>now() THEN stream_ready ELSE false END
			 FROM candidates WHERE s.id=candidates.id RETURNING s.*`,
				[nodeId, remotePrefix],
			)
		).rows;
		const current = new Set(owned.map((row) => row.id));
		for (const [id, stream] of activeStreams) {
			if (!current.has(id)) stream.abort();
		}
		for (const session of owned) {
			if (activeStreams.has(session.id)) continue;
			const controller = new AbortController();
			activeStreams.set(session.id, controller);
			const signal = AbortSignal.any([controller.signal, shutdown.signal]);
			void observe(session, signal)
				.catch(() => {})
				.finally(() => {
					controller.abort();
					activeStreams.delete(session.id);
				});
		}
	}

	function start() {
		task ??= (async () => {
			while (!shutdown.signal.aborted) {
				await tick().catch(() => {});
				await delay(interval, undefined, { signal: shutdown.signal }).catch(() => {});
			}
		})();
	}

	async function close() {
		shutdown.abort();
		await task;
		await Promise.allSettled(activeActions.values());
		await pool.query("UPDATE collaboration_sessions SET lease_until=now(),stream_ready=false WHERE lease_owner=$1", [
			nodeId,
		]);
	}
	return { nodeId, find, touch, send, start, close };
}
