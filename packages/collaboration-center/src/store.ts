import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import pg from "pg";

export const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export interface Device {
	id: string;
	group_id: string;
	label: string;
	scopes: string[];
	generation: number;
}

export interface Session {
	id: string;
	group_id: string;
	remote_id: string | null;
	version: number;
	creating: boolean;
	lease_owner: string | null;
	lease_epoch: number;
	stream_ready: boolean;
}

export interface Tool {
	name: string;
	description: string;
	parameters: Record<string, unknown>;
	approval: boolean;
}

export interface LocalScope {
	grantId: string;
	workspace: string;
}

export interface BashPreview {
	command: string;
	cwd: string;
}

// Both aliases appear in approval, dispatch and revocation checks. A scoped call
// must match the exact grant captured when it was requested.
export const sameLocalScope = `(
	(t.local_scopes IS NULL AND i.local_scope IS NULL) OR
	(i.local_scope IS NOT NULL AND t.local_scopes -> (i.session_id::text) = i.local_scope)
)`;

export interface Invocation {
	local_scope: LocalScope | null;
	approved: boolean;
	deadline: Date;
	mcp_node: string | null;
	tool_fingerprint: string | null;
	id: string;
	session_id: string;
	turn_id: string;
	call_id: string;
	device_id: string | null;
	tool_name: string;
	status: string;
	error: string | null;
}

const schema = `
CREATE TABLE IF NOT EXISTS collaboration_groups (
	id uuid PRIMARY KEY, owner text NOT NULL, name text NOT NULL
);
CREATE TABLE IF NOT EXISTS collaboration_invites (
	hash text PRIMARY KEY, group_id uuid NOT NULL REFERENCES collaboration_groups(id),
	scopes text[] NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS collaboration_devices (
	id uuid PRIMARY KEY, group_id uuid NOT NULL REFERENCES collaboration_groups(id),
	label text NOT NULL, scopes text[] NOT NULL, token_hash text UNIQUE NOT NULL,
	revoked boolean NOT NULL DEFAULT false, generation integer NOT NULL DEFAULT 0,
	online_until timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS collaboration_devices_group ON collaboration_devices(group_id);
CREATE TABLE IF NOT EXISTS collaboration_tools (
	device_id uuid NOT NULL REFERENCES collaboration_devices(id), name text NOT NULL,
	description text NOT NULL, parameters jsonb NOT NULL, approval boolean NOT NULL,
	generation integer NOT NULL, PRIMARY KEY(device_id, name)
);
ALTER TABLE collaboration_tools ADD COLUMN IF NOT EXISTS local_scopes jsonb;
ALTER TABLE collaboration_tools ADD COLUMN IF NOT EXISTS connection_bound boolean NOT NULL DEFAULT false;
ALTER TABLE collaboration_tools ADD COLUMN IF NOT EXISTS fingerprint text GENERATED ALWAYS AS (
	md5(name || chr(1) || description || chr(1) || parameters::text || approval::text)
) STORED;
CREATE TABLE IF NOT EXISTS collaboration_sessions (
	id uuid PRIMARY KEY, group_id uuid NOT NULL REFERENCES collaboration_groups(id),
	remote_id text UNIQUE, version integer NOT NULL DEFAULT 0, creating boolean NOT NULL DEFAULT false,
	active_until timestamptz NOT NULL DEFAULT now(), lease_until timestamptz NOT NULL DEFAULT now(),
	lease_owner text, lease_epoch integer NOT NULL DEFAULT 0, stream_ready boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS collaboration_sessions_active ON collaboration_sessions(active_until);
CREATE INDEX IF NOT EXISTS collaboration_sessions_group ON collaboration_sessions(group_id);
CREATE TABLE IF NOT EXISTS collaboration_commands (
	session_id uuid NOT NULL REFERENCES collaboration_sessions(id), id text NOT NULL,
	hash text NOT NULL, status text NOT NULL, PRIMARY KEY(session_id, id)
);
CREATE TABLE IF NOT EXISTS collaboration_invocations (
	id uuid PRIMARY KEY, session_id uuid NOT NULL REFERENCES collaboration_sessions(id),
	turn_id text NOT NULL, call_id text NOT NULL, device_id uuid REFERENCES collaboration_devices(id),
	tool_name text NOT NULL, status text NOT NULL, error text, result_hash text,
	deadline timestamptz NOT NULL DEFAULT now() + interval '2 minutes',
	delivered_generation integer, UNIQUE(session_id, turn_id, call_id)
);
ALTER TABLE collaboration_invocations ADD COLUMN IF NOT EXISTS tool_fingerprint text;
ALTER TABLE collaboration_invocations ADD COLUMN IF NOT EXISTS mcp_node text;
ALTER TABLE collaboration_invocations ADD COLUMN IF NOT EXISTS target_generation integer;
ALTER TABLE collaboration_invocations ADD COLUMN IF NOT EXISTS local_scope jsonb;
ALTER TABLE collaboration_invocations ADD COLUMN IF NOT EXISTS approved boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS collaboration_invocations_device ON collaboration_invocations(device_id, status);
CREATE TABLE IF NOT EXISTS collaboration_function_results (
	session_id uuid NOT NULL REFERENCES collaboration_sessions(id),
	turn_id text NOT NULL, call_id text NOT NULL,
	deadline timestamptz NOT NULL DEFAULT now() + interval '125 seconds',
	submitting boolean NOT NULL DEFAULT false,
	PRIMARY KEY(session_id, turn_id, call_id)
);
CREATE TABLE IF NOT EXISTS collaboration_audit (
	id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	group_id uuid NOT NULL REFERENCES collaboration_groups(id),
	actor text NOT NULL, operation text NOT NULL, target text NOT NULL,
	at timestamptz NOT NULL DEFAULT now()
);
`;

export async function migrate(pool: Pool) {
	await transaction(pool, async (db) => {
		await db.query("SELECT pg_advisory_xact_lock(1706190321)");
		await db.query(schema);
	});
}

export async function transaction<T>(pool: Pool, work: (db: PoolClient) => Promise<T>): Promise<T> {
	const db = await pool.connect();
	try {
		await db.query("BEGIN");
		const result = await work(db);
		await db.query("COMMIT");
		return result;
	} catch (error) {
		await db.query("ROLLBACK").catch(() => {});
		throw error;
	} finally {
		db.release();
	}
}

export function createPool(connectionString: string) {
	return new pg.Pool({ connectionString, connectionTimeoutMillis: 5_000, statement_timeout: 10_000 });
}
