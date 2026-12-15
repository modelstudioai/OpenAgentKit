/** 在已 prepare 的交付目录验证 SQLite 旧版升级，全程不继承现有业务环境。 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import manifest from "../../apps/server/src/store/migration-manifest.json" with { type: "json" };

const bundle = resolve(process.argv[2]);
const tool = join(bundle, "auth-upgrade.mjs");
const bin = (batch) => join(bundle, batch, "runtime/server/dist/bin.js");
await mkdir(".scratch", { recursive: true });
const dir = await mkdtemp(resolve(".scratch/auth-proof-"));
const file = join(dir, "kit.sqlite");
const legacy = "admin:admin:1289abcd";
const origin = "http://localhost:45566";
const secret = () => "Aa1!" + randomUUID().slice(0, 23);
const machine = randomUUID();
const env = {
	HOME: dir,
	KIT_GATEWAY: "mock",
	KIT_CORS_ORIGINS: origin,
	KIT_ENV_FILE: "off",
	KIT_DATA_DIR: dir,
	KIT_MAINTENANCE_DIR: dir,
	KIT_BACKUP_DIR: dir,
	KIT_WRITES_STOPPED: "true",
	KIT_MAINTENANCE_ID: "demo",
	KIT_SSO_ENABLED: "false",
	ADMIN_TOKEN: randomUUID(),
	PORT: "0",
};
const original = secret(),
	replacement = secret();
function invoke(args, input, ok = true, environment = env) {
	const result = spawnSync(process.execPath, [tool, ...args], {
		env: environment,
		input: input ?? "",
		encoding: "utf8",
	});
	assert.equal(result.status === 0, ok, args[0] + " " + result.stderr.slice(-180));
	return result.stdout;
}
async function seed() {
	const db = new DatabaseSync(file);
	const id = "046_agent_access_grants";
	db.exec(await readFile("apps/server/src/store/migrations/versions/" + id + ".sql", "utf8"));
	db.exec("CREATE TABLE _kit_migrations(id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
	for (const m of manifest) {
		db.prepare("INSERT INTO _kit_migrations VALUES(?,?)").run(m.id, "2026-01-01");
		if (m.id === id) break;
	}
	db.exec(`INSERT INTO kit_members(member_id,username,display_name,auth_type,status,created_at,updated_at) VALUES('existing','hist-user','Employee','oidc','active','2026','2026');
 INSERT INTO kit_sessions(session_id,subject_id,purpose,agent_slug,created_at) VALUES('existing-chat','existing','experience','one','2026');
 INSERT INTO kit_uploaded_files VALUES('old-file','${legacy}','2026','admin_debug');
 INSERT INTO kit_operations(operation_id,kind,subject,status,created_at,updated_at) VALUES('old-operation','publish','${legacy}','succeeded','2026','2026');
 INSERT INTO kit_resource_drafts(draft_id,owner,status,phase,created_at,updated_at) VALUES('old-draft','${legacy}','draft','editable','2026','2026');
 INSERT INTO kit_audit(at,subject,action,target) VALUES('2026','${legacy}','templates.create','one');`);
	db.close();
}
function get(sql) {
	const db = new DatabaseSync(file, { readOnly: true });
	try {
		return db.prepare(sql).get();
	} finally {
		db.close();
	}
}
async function smoke(batch, admin_id) {
	const server = spawn(process.execPath, [bin(batch)], { env, stdio: ["ignore", "ignore", "pipe"] });
	try {
		const lines = createInterface({ input: server.stderr });
		let api;
		for await (const line of lines) {
			api = line.match(/http:\/\/localhost:\d+/)?.[0];
			if (api) break;
		}
		assert(api, "本地服务启动失败");
		const post = (path, body, headers = { origin, "x-kit-session": "cookie" }) =>
			fetch(api + "/api/" + path, {
				method: "POST",
				headers: { ...headers, "content-type": "application/json" },
				body: JSON.stringify(body),
			});
		const login = await post("admin/auth/login", { username: "demo-owner", password: replacement });
		assert.equal(login.status, 200);
		assert(login.headers.get("set-cookie").includes("HttpOnly"));
		assert((await post("admin/auth/register", { username: "blocked", password: secret() })).status >= 400);
		const headers = { authorization: "Bearer " + machine };
		assert.equal((await fetch(api + "/api/admin/members", { headers })).status, 200);
		if (batch === "C") return;
		const input = { legacy_subject: legacy, admin_id };
		const mapping = join(dir, "mapping.json");
		await writeFile(mapping, JSON.stringify([{ ...input, verified: true, shared: false }]));
		const planEnv = { ...env, KIT_API_BASE: api, KIT_MACHINE_TOKEN: machine };
		assert.match(invoke(["plan", mapping], undefined, true, planEnv), /old-operation/);
		const request = async () => (await (await post("admin/legacy-ownership/plan", input, headers)).json()).data;
		const apply = ({ plan_id, confirm_token }) =>
			post("admin/legacy-ownership/apply", { ...input, plan_id, confirm_token }, headers);
		const stale = await request();
		assert.deepEqual(stale.draft_ids, ["old-draft"]);
		const db = new DatabaseSync(file);
		db.exec("UPDATE kit_operations SET updated_at='2027'");
		db.close();
		assert.equal((await apply(stale)).status, 409);
		const preview = await request();
		assert.equal(preview.audit_count, 1);
		assert.equal((await apply(preview)).status, 200);
		assert.equal((await apply(preview)).status, 409);
		assert.match(invoke(["plan", mapping], undefined, true, planEnv), /已完成/);
		await writeFile(mapping, JSON.stringify([{ ...input, verified: true, shared: true }]));
		invoke(["plan", mapping], undefined, false, planEnv);
		assert.equal(get("SELECT subject FROM kit_operations").subject, preview.admin_subject);
		assert.equal(get("SELECT owner FROM kit_resource_drafts").owner, preview.admin_subject);
		assert.equal(get("SELECT subject FROM kit_audit WHERE target='one'").subject, legacy);
		assert.equal(get("SELECT subject_id FROM kit_uploaded_files").subject_id, legacy);
	} finally {
		if (server.exitCode === null && server.signalCode === null) {
			const exit = once(server, "exit");
			server.kill();
			await exit;
		}
	}
}
try {
	await seed();
	invoke(["dry-run"]);
	invoke(["compat"], undefined, false);
	invoke(["compat", "--original-config"]);
	invoke(["compat"]);
	invoke(["init", "demo-owner"], original);
	invoke(["init", "other-owner"], secret(), false);
	const id = get("SELECT member_id FROM kit_members WHERE type='admin'").member_id;
	invoke(["reset", id, "--confirm=wrong"], replacement, false);
	invoke(["reset", id, "--confirm=" + id], replacement);
	env.KIT_MACHINE_TOKENS = "migration:" + machine;
	await smoke("B", id);
	invoke(["cleanup"], undefined, false);
	const evidence = join(dir, "approval.json");
	const record = { from: 48, to: 49, offline: "demo", pending: [] };
	for (const key of [
		"backup",
		"restore",
		"admins",
		"scripts",
		"clients",
		"groups",
		"dependencies",
		"ownership",
		"approval",
	])
		record[key] = "fixture-" + key;
	await writeFile(evidence, JSON.stringify(record));
	const args = ["cleanup", evidence, "--approve=048-to-049"];
	invoke(args, undefined, false);
	delete env.ADMIN_TOKEN;
	const custom = new DatabaseSync(file);
	custom.exec("CREATE VIEW local_view AS SELECT auth_type FROM kit_members");
	invoke(args, undefined, false);
	custom.exec("DROP VIEW local_view");
	custom.close();
	invoke(args, undefined, false, { ...env, KIT_ADMIN_PASSWORD_LOGIN_ENABLED: "false" });
	const blocked = spawnSync(process.execPath, [bin("C"), "accounts", "init", "third-owner"], { env, input: secret() });
	assert.notEqual(blocked.status, 0);
	assert.match(get("SELECT MAX(id) AS id FROM _kit_migrations").id, /^048/);
	invoke(args);
	invoke(args);
	assert.equal(get("SELECT subject_id FROM kit_sessions WHERE session_id='existing-chat'").subject_id, "existing");
	assert.equal(get("SELECT COUNT(*) n FROM pragma_table_info('kit_members') WHERE name='auth_type'").n, 0);
	await smoke("C", id);
	const backup = (await readdir(dir)).find((name) => name.startsWith("kit-46-"));
	const restore = join(dir, "rollback");
	await mkdir(restore);
	await copyFile(join(dir, backup, "kit.sqlite"), join(restore, "kit.sqlite"));
	assert.match(invoke(["check"], undefined, true, { ...env, KIT_DATA_DIR: restore }), /"version":46/);
	const fresh = join(dir, "fresh");
	await mkdir(fresh);
	const empty = { ...env, KIT_DATA_DIR: fresh };
	invoke(["compat"], undefined, true, empty);
	assert.match(invoke(["check"], undefined, true, empty), /"version":48/);
	const dual = {
		...env,
		KIT_DATA_DIR: restore,
		KIT_SSO_ENABLED: "true",
		KIT_OIDC_CLIENT_TYPE: "confidential",
		KIT_OIDC_CLIENT_SECRET: secret(),
		KIT_OIDC_ISSUER: "http://localhost:18901/realms/fixture",
		KIT_OIDC_CLIENT_ID: "fixture",
		KIT_OIDC_AUDIENCE: "kit-api",
		KIT_OIDC_ADMIN_GROUP: "/ops",
		KIT_OIDC_USER_GROUP: "/staff",
		KIT_OIDC_REDIRECT_URIS: "http://localhost:45567/",
		KIT_OIDC_ADMIN_REDIRECT_URI: origin + "/",
	};
	const capture = spawnSync(process.execPath, [join(bundle, "A/runtime/server/dist/offline.mjs")], { env: dual });
	assert.equal(capture.status, 0);
	assert.match(invoke(["check"], undefined, true, dual), /"version":47/);
	invoke(["compat", "--original-config"], undefined, false, { ...dual, KIT_OIDC_ADMIN_GROUP: "" });
	invoke(["compat", "--original-config"], undefined, true, dual);
	assert.match(invoke(["check"], undefined, true, dual), /legacy_dual/);
	invoke(["check"], undefined, false, { ...dual, KIT_OIDC_ADMIN_GROUP: "/other" });
	console.log("通过新装、双组基线、047 续跑与指纹变更拒绝");
	console.log("通过 046→048、首管保护、恢复口令、计划漂移拒绝、资源迁移、拒绝未批准清理、049、重复执行及 046 备份恢复");
} finally {
	await rm(dir, { recursive: true, force: true });
}
