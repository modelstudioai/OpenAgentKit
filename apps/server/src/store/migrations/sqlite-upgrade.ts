import type { DatabaseSync } from "node:sqlite";
import type { Migration, Step, TableChange } from "../metadata/model.ts";
import { sqliteTableDifference } from "../metadata/sqlite-model.ts";
import { sqliteHistory } from "../sqlite-history.ts";
import { program } from "./generated/sqlite.ts";
import { normalizeLoginHistory } from "./login-history.ts";

function applyVersion(db: DatabaseSync, id: string, apply: () => void, rebuild = false) {
	if (rebuild) db.exec("PRAGMA foreign_keys = OFF");
	try {
		db.exec("BEGIN IMMEDIATE");
		try {
			if (!db.prepare("SELECT 1 FROM _kit_migrations WHERE id = ?").get(id)) {
				apply();
				if (rebuild && db.prepare("PRAGMA foreign_key_check").get()) throw new Error("SQLite 重建后有外键冲突");
				db.prepare("INSERT INTO _kit_migrations (id, applied_at) VALUES (?, ?)").run(id, new Date().toISOString());
			}
			db.exec("COMMIT");
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
	} finally {
		if (rebuild) db.exec("PRAGMA foreign_keys = ON");
	}
}

/** 重建表会删除部署方额外的非唯一索引。保留原始定义，包含表达式和部分索引。 */
function extraTableIndexes(db: DatabaseSync, { name, before, after }: TableChange) {
	if (!before || !after) return [];
	const managed = new Set([...before.indexes, ...after.indexes].map((index) => index.name));
	const indexes = db
		.prepare(`SELECT s.name, s.sql FROM sqlite_schema s JOIN pragma_index_list(?) i ON i.name = s.name
		WHERE s.type = 'index' AND s.tbl_name = ? AND i."unique" = 0`)
		.all(name, name) as { name: string; sql: string }[];
	return indexes.filter((index) => !managed.has(index.name));
}

function applyStep(db: DatabaseSync, id: string, step: Step, rebuild = false) {
	if ("data" in step) {
		for (const sql of step.data) db.exec(sql);
		return;
	}
	if (!("sql" in step)) throw new Error(`SQLite 迁移包含未识别的数据转换：${id}`);
	for (const { name, before, after } of step.changes) {
		const difference = sqliteTableDifference(db, name, before, after);
		if (difference) throw new Error(`SQLite 迁移 ${id}：${name} 的 ${difference} 与迁移前结构不符`);
	}
	const extraIndexes = rebuild ? step.changes.flatMap((change) => extraTableIndexes(db, change)) : [];
	db.exec(step.sql);
	for (const { name, sql } of extraIndexes) {
		if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name=?").get(name)) db.exec(sql);
	}
	for (const { name, before, after } of step.changes) {
		const difference = sqliteTableDifference(db, name, after, before);
		if (difference) throw new Error(`SQLite 迁移 ${id}：${name} 的 ${difference} 与迁移后结构不符`);
	}
}

function applyNewVersions(db: DatabaseSync, versions: Migration[], raw: Set<string>) {
	const known = new Set(versions.map((version) => version.id));
	const { applied, inherited } = normalizeLoginHistory(raw, known);
	for (const id of applied) {
		if (Number.parseInt(id, 10) >= 33 && !known.has(id)) throw new Error(`SQLite 迁移记录包含未知版本：${id}`);
	}
	const firstPending = versions.findIndex((version) => !applied.has(version.id));
	if (firstPending < 0) return;
	const pending = versions.slice(firstPending);
	if (pending.some((version) => applied.has(version.id) && !inherited.has(version.id))) {
		throw new Error(`SQLite 迁移记录不连续，缺少版本：${pending[0]!.id}`);
	}
	for (const migration of pending) {
		if (inherited.has(migration.id)) continue;
		applyVersion(
			db,
			migration.id,
			() => {
				for (const step of migration.steps) applyStep(db, migration.id, step, migration.sqliteRebuild);
			},
			migration.sqliteRebuild,
		);
	}
}

/** 旧库按已登记的历史继续，每个版本在写锁内再次检查并提交。 */
export function upgradeSqlite(db: DatabaseSync, applied: Set<string>, upgrades: Migration[] = program.upgrades) {
	for (const migration of sqliteHistory) {
		if (applied.has(migration.id)) continue;
		applyVersion(db, migration.id, () => {
			if (migration.run) migration.run(db);
			else db.exec(migration.sql!);
		});
	}
	applyNewVersions(db, upgrades, applied);
}
