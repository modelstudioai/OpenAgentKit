import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const env = process.env;
const require = createRequire(new URL("./C/runtime/server/package.json", import.meta.url));
const versions = [
	"046_agent_access_grants",
	"047_auth_account_expansion",
	"048_auth_identity_backfill",
	"049_auth_credential_cleanup",
];
export const driver = env.KIT_DB_DRIVER?.trim() === "pg" ? "postgres" : env.KIT_DB_DRIVER?.trim() || "sqlite";
export const sqliteFile = join(env.KIT_DATA_DIR?.trim() || ".", "kit.sqlite");

async function connection(target) {
	if (driver === "sqlite") {
		const db = new DatabaseSync(target, { readOnly: true });
		return { rows: async (sql) => db.prepare(sql).all(), close: () => db.close() };
	}
	const url = new URL(target);
	const mysql = driver === "mysql";
	assert(
		mysql ? url.protocol === "mysql:" : driver === "postgres" && ["postgres:", "postgresql:"].includes(url.protocol),
	);
	const options = {
		host: url.hostname.replace(/^\[|\]$/g, ""),
		port: Number(url.port || (mysql ? 3306 : 5432)),
		database: decodeURIComponent(url.pathname.slice(1)),
		user: decodeURIComponent(url.username),
		password: decodeURIComponent(url.password),
		ssl:
			url.searchParams.get("ssl") === "true"
				? { rejectUnauthorized: true, ...(mysql ? { verifyIdentity: true } : {}) }
				: undefined,
	};
	if (mysql) {
		const db = await require("mysql2/promise").createConnection(options);
		return { rows: async (sql) => (await db.query(sql))[0], close: () => db.end() };
	}
	const db = new (require("pg").Client)(options);
	await db.connect();
	return { rows: async (sql) => (await db.query(sql)).rows, close: () => db.end() };
}

function checkPolicy(row) {
	if (!row) return;
	assert(["standard", "legacy_dual"].includes(row.policy), "基线未复核");
	if (row.policy === "legacy_dual") {
		const e = env;
		const fields = ["ISSUER", "CLIENT_ID", "AUDIENCE", "ADMIN_GROUP", "USER_GROUP", "ADMIN_REDIRECT_URI"].map((key) =>
			e["KIT_OIDC_" + key]?.trim(),
		);
		const fp = createHash("sha256").update(JSON.stringify(fields)).digest("hex");
		assert(
			fields.every(Boolean) &&
				fp === row.policy_hash &&
				e.KIT_OIDC_CLIENT_TYPE?.trim() === "confidential" &&
				(e.KIT_SSO_ENABLED?.trim() || e.KIT_KEYCLOAK_ENABLED?.trim()) !== "false",
			"存量双组配置不符",
		);
	}
}
async function inspectRegistry(rows) {
	if (driver === "sqlite") {
		assert((await rows("PRAGMA integrity_check"))[0].integrity_check === "ok");
		assert(!(await rows("PRAGMA foreign_key_check")).length);
	}
	const tables = await rows(
		driver === "sqlite"
			? "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'"
			: driver === "postgres"
				? "SELECT table_name AS name FROM information_schema.tables WHERE table_schema=current_schema()"
				: "SELECT table_name AS name FROM information_schema.tables WHERE table_schema=DATABASE()",
	);
	if (!tables.length) return 0;
	assert(
		tables.some((t) => t.name === "_kit_migrations"),
		"非空库缺迁移登记",
	);
	if (driver === "mysql" && tables.some((t) => t.name === "_kit_migration_progress"))
		assert(!(await rows("SELECT id FROM _kit_migration_progress")).length, "存在未完成迁移");
	const history = (await rows("SELECT id FROM _kit_migrations ORDER BY id")).map((r) => r.id);
	const recent = history.filter((id) => /^\d{3}_/.test(id) && Number(id.slice(0, 3)) >= 46);
	assert(recent.length && recent.every((id, i) => id === versions[i]), "仅支持连续的 046 至 049");
	return 45 + recent.length;
}

const actors =
	"SELECT owner AS actor FROM kit_resource_drafts UNION SELECT subject AS actor FROM kit_operations UNION SELECT subject AS actor FROM kit_audit UNION SELECT subject_id AS actor FROM kit_sessions UNION SELECT subject_id AS actor FROM kit_uploaded_files";
async function dependencies(rows) {
	if (driver === "sqlite")
		return (
			await rows(
				"SELECT 1 FROM sqlite_schema WHERE type IN ('view','trigger','index') AND lower(sql) LIKE '%auth_type%'",
			)
		).length;
	const schema = driver === "mysql" ? "DATABASE()" : "current_schema()";
	const views = await rows(
		`SELECT 1 FROM information_schema.views WHERE table_schema=${schema} AND (view_definition IS NULL OR lower(view_definition) LIKE '%auth_type%')`,
	);
	const triggers = await rows(
		`SELECT 1 FROM information_schema.triggers WHERE trigger_schema=${schema} AND (event_object_table='kit_members' OR lower(action_statement) LIKE '%auth_type%')`,
	);
	return views.length + triggers.length;
}
export async function completedOwners() {
	const target = driver === "sqlite" ? sqliteFile : env.KIT_DATABASE_URL;
	const db = await connection(target);
	try {
		const rows = await db.rows(
			"SELECT a.legacy_subject,p.member_id FROM kit_admin_legacy_subjects a LEFT JOIN kit_admin_principals p ON p.subject=a.admin_subject",
		);
		return new Map(rows.map((row) => [row.legacy_subject, row.member_id]));
	} finally {
		await db.close();
	}
}
async function inventory(rows, version) {
	const count = async (sql) => Number((await rows("SELECT COUNT(*) AS n FROM " + sql))[0].n);
	const counts = {};
	for (const table of [
		"kit_members",
		"kit_oidc_member_bindings",
		"kit_resource_drafts",
		"kit_audit",
		"kit_operations",
		"kit_sessions",
		"kit_uploaded_files",
		"catalog_agents",
		"quota_override",
		"kit_admin_legacy_subjects",
	])
		counts[table] = await count(table);
	const pending = (
		await rows(
			"SELECT actor FROM (" +
				actors +
				") src LEFT JOIN kit_admin_legacy_subjects m ON m.legacy_subject=src.actor WHERE m.legacy_subject IS NULL AND (actor LIKE 'admin:admin:%' OR actor LIKE 'admin:auditor:%') ORDER BY actor",
		)
	)
		.map((r) => r.actor)
		.filter((a) => /^admin:(admin|auditor):[0-9a-f]{8}$/.test(a));
	const result = {
		version,
		counts,
		pending,
		debug: await count("kit_sessions WHERE purpose='admin_debug'"),
		debugFiles: await count("kit_uploaded_files WHERE purpose='admin_debug'"),
		orphans: await count(
			"kit_oidc_member_bindings b LEFT JOIN kit_members m ON m.member_id=b.member_id AND m.type=b.type WHERE b.member_id IS NOT NULL AND m.member_id IS NULL",
		),
	};
	if (version >= 47) {
		const [policy] = await rows("SELECT policy,policy_hash FROM kit_auth_baseline WHERE scope='deployment'");
		if (version === 47 && !policy) return { ...result, policy: "missing" };
		checkPolicy(policy);
		result.policy = policy?.policy ?? "fresh";
	}
	if (version >= 48) {
		result.dependencies = await dependencies(rows);
		result.unmapped = await count(
			"kit_members m LEFT JOIN kit_admin_principals p ON m.member_id=p.member_id WHERE m.type='admin' AND p.member_id IS NULL",
		);
		const pwd = env.KIT_ADMIN_PASSWORD_LOGIN_ENABLED?.trim() !== "false";
		const oidc =
			(env.KIT_SSO_ENABLED?.trim() || env.KIT_KEYCLOAK_ENABLED?.trim()) !== "false" &&
			env.KIT_OIDC_ADMIN_REDIRECT_URI?.trim();
		result.admins = await count(
			`kit_members m JOIN kit_admin_principals p ON m.member_id=p.member_id WHERE m.type='admin' AND m.status='active' AND ((${pwd ? 1 : 0}=1 AND m.password_hash IS NOT NULL) OR (${oidc ? 1 : 0}=1 AND EXISTS (SELECT 1 FROM kit_oidc_member_bindings b WHERE b.type='admin' AND b.member_id=m.member_id AND b.revoked_at IS NULL)))`,
		);
		result.activeBearer = await count(
			"kit_member_sessions WHERE transport='bearer' AND expires_at > '" + new Date().toISOString() + "'",
		);
		result.mismatch = await count(
			"kit_admin_sessions s LEFT JOIN kit_admin_principals p ON p.member_id=s.member_id WHERE p.subject IS NULL OR p.subject<>s.subject",
		);
	}
	return result;
}

export async function inspect(target = driver === "sqlite" ? sqliteFile : env.KIT_DATABASE_URL) {
	if (driver === "sqlite" && !existsSync(target)) return { version: 0 };
	const db = await connection(target);
	try {
		const version = await inspectRegistry(db.rows);
		return version ? await inventory(db.rows, version) : { version };
	} finally {
		await db.close();
	}
}
