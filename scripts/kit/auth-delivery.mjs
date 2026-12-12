/** 对照可交付压缩包与同次 db:render，生成独立评审材料，不连接客户数据库。 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const [batch, source = ".", archive = ".scratch/kit-release.tgz", destination = ".scratch/auth-review"] =
	process.argv.slice(2);
const ids = [
	"046_agent_access_grants",
	"047_auth_account_expansion",
	"048_auth_identity_backfill",
	"049_auth_credential_cleanup",
];
const index = ["", "A", "B", "C"].indexOf(batch);
assert.ok(index > 0, "指定 A、B 或 C");
const root = resolve(destination, batch);
const listing = execFileSync("tar", ["-tzf", archive], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).split("\n");
function archiveFile(name) {
	const entries = listing.filter((p) => p === name || p === `./${name}`);
	assert.equal(entries.length, 1, name);
	const data = execFileSync("tar", ["-xOf", archive, entries[0]], { maxBuffer: 32 * 1024 * 1024 });
	assert.ok(data.length > 0, name);
	return data;
}
for (const part of [
	"server/dist/bin.js",
	"sites/web/index.html",
	"sites/console/index.html",
	"sites/storybook/index.html",
])
	archiveFile(part);
const release = JSON.parse(archiveFile("release.json"));
assert.equal(release.workingTree, "clean");
assert.equal(release.revision, execFileSync("git", ["rev-parse", "HEAD"], { cwd: source, encoding: "utf8" }).trim());
const sums = [];
const hash = createHash("sha256");
for await (const piece of createReadStream(archive)) hash.update(piece);
sums.push(`${hash.digest("hex")}  kit-release.tgz`);
await mkdir(root, { recursive: true });
async function save(name, value) {
	await writeFile(join(root, name), value);
	sums.push(`${createHash("sha256").update(value).digest("hex")}  ${name}`);
}
await save("release.json", `${JSON.stringify({ ...release, batch, from: ids[index - 1], to: ids[index] }, null, 2)}\n`);

function checks(driver, stage) {
	const tables = [
		"kit_resource_drafts",
		"kit_operations",
		"kit_sessions",
		"kit_uploaded_files",
		"quota_override",
		"kit_audit",
		"kit_admin_legacy_subjects",
	];
	const queries = [
		"SELECT COUNT(*) AS versions, MAX(id) AS latest FROM _kit_migrations",
		"SELECT type,status, CASE WHEN password_hash IS NULL THEN 0 ELSE 1 END AS has_password, COUNT(*) AS accounts FROM kit_members GROUP BY type,status,CASE WHEN password_hash IS NULL THEN 0 ELSE 1 END",
		"SELECT b.type, CASE WHEN b.member_id IS NULL THEN 0 ELSE 1 END AS bound, COUNT(*) AS bindings FROM kit_oidc_member_bindings b GROUP BY b.type,CASE WHEN b.member_id IS NULL THEN 0 ELSE 1 END",
		"SELECT COUNT(*) AS orphan_bindings FROM kit_oidc_member_bindings b LEFT JOIN kit_members m ON m.member_id=b.member_id AND m.type=b.type WHERE b.member_id IS NOT NULL AND m.member_id IS NULL",
		"SELECT COUNT(*) AS multiple_bindings FROM (SELECT member_id FROM kit_oidc_member_bindings WHERE member_id IS NOT NULL GROUP BY member_id,type,issuer_key HAVING COUNT(*)>1) d",
		"SELECT COUNT(*) AS shared_names FROM (SELECT username FROM kit_members GROUP BY username HAVING COUNT(DISTINCT type)>1) n",
		"SELECT transport,login_method,COUNT(*) AS sessions_count FROM kit_member_sessions GROUP BY transport,login_method",
		"SELECT COUNT(*) AS admin_sessions FROM kit_admin_sessions",
		...tables.map((t) => `SELECT COUNT(*) AS count_${t} FROM ${t}`),
		"SELECT purpose,COUNT(*) AS sessions_count FROM kit_sessions GROUP BY purpose",
		"SELECT COUNT(*) AS unclaimed_owners FROM (SELECT owner AS actor FROM kit_resource_drafts UNION SELECT subject AS actor FROM kit_operations UNION SELECT subject AS actor FROM kit_audit) t LEFT JOIN kit_admin_legacy_subjects a ON a.legacy_subject=t.actor WHERE (t.actor LIKE 'admin:admin:%' OR t.actor LIKE 'admin:auditor:%') AND a.legacy_subject IS NULL",
	];
	if (driver === "mysql") queries.push("SELECT COUNT(*) AS pending_steps FROM _kit_migration_progress");
	if (stage >= 1)
		queries.push(
			"SELECT policy,COUNT(*) AS baseline_count FROM kit_auth_baseline WHERE scope='deployment' GROUP BY policy",
			"SELECT COUNT(*) AS revoked FROM kit_oidc_member_bindings WHERE revoked_at IS NOT NULL",
			"SELECT type,authorization_version,COUNT(*) AS total FROM kit_members GROUP BY type,authorization_version",
			"SELECT COUNT(*) AS unmapped_admins FROM kit_members m LEFT JOIN kit_admin_principals p ON p.member_id=m.member_id WHERE m.type='admin' AND p.member_id IS NULL",
			"SELECT COUNT(*) AS mismatched_actor FROM kit_admin_sessions s LEFT JOIN kit_admin_principals p ON p.member_id=s.member_id WHERE p.subject IS NULL OR p.subject<>s.subject",
			...["admin", "member"].map(
				(t) =>
					`SELECT COUNT(*) AS uncertain_${t}_sessions FROM kit_${t}_sessions s LEFT JOIN kit_members m ON m.member_id=s.member_id AND m.type='${t}' WHERE m.member_id IS NULL OR s.authorization_version IS NULL OR m.authorization_version<>s.authorization_version OR m.status<>'active' OR s.login_method IS NULL OR s.login_method NOT IN ('password','oidc') OR (s.login_method='oidc' AND NOT EXISTS (SELECT 1 FROM kit_oidc_member_bindings b WHERE b.member_id=s.member_id AND b.type=m.type AND b.subject_key=s.oidc_subject_key AND b.bound_at=s.oidc_bound_at AND b.revoked_at IS NULL))`,
			),
		);
	return `-- 仅用于已安装的 ${ids[stage]}，请使用只读账户在无并发写入的副本运行。\n${queries.join(";\n")};\n`;
}

for (const driver of ["sqlite", "mysql", "postgres"]) {
	await mkdir(join(root, driver), { recursive: true });
	for (const kind of ["migrations", "schema"]) {
		const name = `${kind}.${driver}.sql`;
		const bytes = archiveFile(`server/dist/migrations/${name}`);
		const same = await readFile(join(source, "apps/server/src/store/migrations/generated", name));
		assert.ok(bytes.equals(same), `${name} 与生成目录不一致`);
		await save(`${driver}/${name}`, bytes);
		const sql = bytes.toString();
		if (kind === "schema") {
			assert.equal(/\bauth_type\b/.test(sql), index !== 3);
			continue;
		}
		const versions = [...sql.matchAll(/^-- (\d{3}_\w+)$/gm)].map((m) => m[1]);
		assert.equal(versions.at(-1), ids[index]);
		assert.equal(versions.at(-2), ids[index - 1]);
		const delta = sql.slice(sql.lastIndexOf(`-- ${ids[index]}`));
		assert.ok(delta.trim().length > ids[index].length + 8);
		await save(
			`${driver}/delta-review.sql`,
			`-- 仅审阅。由同版本 Server 负责加锁、约束定位、登记和中断恢复，禁止手工重放。\n${delta}`,
		);
	}
	await save(`${driver}/precheck.sql`, checks(driver, index - 1));
	await save(`${driver}/postcheck.sql`, checks(driver, index));
}
await writeFile(join(root, "SHA256SUMS"), `${sums.join("\n")}\n`);
process.stdout.write(`已核对发行包和六个 SQL，评审目录 ${root}\n`);
