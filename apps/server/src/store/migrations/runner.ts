import {
	applyVersions,
	assertBootstrapObjects,
	checkSchema,
	type ExternalRegistry,
	MigrationError,
	type MysqlTransaction,
	mysqlMigrationFingerprint,
	nativeBootstrapPrefix,
	type PendingVersion,
	type Progress,
	validateCurrent,
} from "../external-execution.ts";
import type { ExternalDialect, MigrationConnection } from "../metadata/catalog.ts";
import type { Migration, MigrationProgram, Schema } from "../metadata/model.ts";
import { initialRows, initialTableSteps } from "./bootstrap.ts";
import { normalizeBranchHistory, priorLoginVersions, priorUsageVersions } from "./branch-history.ts";

const bootstrapPrefix = "kit_entity_bootstrap_";
const legacyIds = { mysql: "001_initial_mysql_schema", postgres: "001_initial_postgres_schema" };

function nextVersions(versions: Migration[], raw: Set<string>, legacyId?: string) {
	const known = new Set(versions.map((version) => version.id));
	const { applied, inherited } = normalizeBranchHistory(raw, known);
	for (const id of applied) {
		if (id !== legacyId && !known.has(id)) throw new MigrationError(`数据库迁移记录包含未知版本：${id}`);
	}
	const pending = versions.filter((version) => !applied.has(version.id));
	if (
		pending.length &&
		versions.slice(versions.indexOf(pending[0]!)).some(({ id }) => applied.has(id) && !inherited.has(id))
	) {
		throw new MigrationError(`数据库迁移记录不连续，缺少版本：${pending[0]!.id}`);
	}
	return pending;
}

function knownSchema(versions: Migration[], applied: Set<string>, baseline: Schema = []): Schema {
	const tables = new Map(baseline.map((table) => [table.name, table]));
	const normalized = normalizeBranchHistory(applied, new Set(versions.map(({ id }) => id))).applied;
	const steps = versions.filter(({ id }) => normalized.has(id)).flatMap(({ steps }) => steps);
	for (const { name, after } of steps.flatMap((step) => ("changes" in step ? step.changes : []))) {
		if (after) tables.set(name, after);
		else tables.delete(name);
	}
	return [...tables.values()];
}

/** 主线与分支的建库版本数可能相同，按实际建表指纹区分，再校验已落库的对象。 */
function priorBootstrap(versions: Migration[], prior: Migration[], progress: Progress) {
	const count = Number(progress.id.slice(nativeBootstrapPrefix.length));
	const diverged = prior.findIndex(({ id }, i) => versions[i]?.id !== id);
	if (diverged < 0 || count <= diverged || count > prior.length) return;
	const covered = prior.slice(0, count);
	const [candidate] = initialVersions("mysql", covered, [], progress);
	if (candidate && mysqlMigrationFingerprint(candidate) === progress.fingerprint) return covered;
}

function recoverPriorProgress(
	dialect: ExternalDialect,
	versions: Migration[],
	applied: Set<string>,
	progress: Progress | undefined,
	names: string[],
	legacyId?: string,
): PendingVersion[] | undefined {
	if (dialect !== "mysql" || !progress) return undefined;
	if (versions.some(({ id }) => id === progress.id)) return undefined;
	for (const prior of [priorLoginVersions(versions), priorUsageVersions(versions)]) {
		const migration = prior.find(({ id }) => id === progress.id);
		if (migration) {
			if (nextVersions(prior, applied, legacyId)[0]?.id !== migration.id)
				throw new MigrationError(`数据库旧分支迁移进度与已登记历史不符：${progress.id}`);
			return [migration, ...nextVersions(versions, new Set([...applied, migration.id]), legacyId)];
		}
		if (applied.size || !progress.id.startsWith(nativeBootstrapPrefix)) continue;
		const covered = priorBootstrap(versions, prior, progress);
		if (covered) {
			return [
				...initialVersions(dialect, covered, names, progress),
				...nextVersions(versions, new Set(covered.map(({ id }) => id))),
			];
		}
	}
	return undefined;
}

async function legacyVersions(
	db: MigrationConnection,
	dialect: ExternalDialect,
	program: MigrationProgram,
	applied: Set<string>,
	progress?: Progress,
) {
	const oldId = legacyIds[dialect];
	const adoption = program.adoption;
	if (!adoption || !program.legacy) throw new MigrationError("缺少外部库历史接入定义");
	const versions = [adoption, ...program.upgrades];
	const recovery = recoverPriorProgress(dialect, versions, applied, progress, [], oldId);
	if (recovery) return recovery;
	const pending = nextVersions(versions, applied, oldId);
	if (!applied.has(adoption.id)) {
		await checkSchema(db, dialect, program.legacy, "既有初始版本");
	} else if (pending.length && !progress) {
		await validateCurrent(db, dialect, knownSchema(versions, applied, program.legacy));
	}
	return pending;
}

/** 进度 ID 锚定当时的版本前缀。换版本重启时先按旧快照完成建库，再升级到新实体。 */
function initialVersions(
	dialect: ExternalDialect,
	versions: Migration[],
	names: string[],
	progress?: Progress,
	current?: Schema,
): PendingVersion[] {
	const prefix = progress?.id.startsWith(nativeBootstrapPrefix) ? nativeBootstrapPrefix : bootstrapPrefix;
	const count = progress ? Number(progress.id.slice(prefix.length)) : versions.length;
	if (!Number.isSafeInteger(count) || count <= 0 || count > versions.length)
		throw new MigrationError("待恢复的实体建库版本不在当前迁移清单中");
	const coveredVersions = versions.slice(0, count).map(({ id }) => id);
	const schema = count === versions.length && current ? current : knownSchema(versions, new Set(coveredVersions));
	const ddl = initialTableSteps(schema, dialect);
	assertBootstrapObjects(names, ddl, progress);
	return [
		{
			id: `${prefix}${count}`,
			steps: [...ddl, { data: initialRows }],
			coveredVersions,
		},
		...versions.slice(count),
	];
}

async function registry(
	db: MigrationConnection,
	dialect: ExternalDialect,
	program: MigrationProgram,
	{ names, applied, progress }: ExternalRegistry,
): Promise<PendingVersion[]> {
	const oldId = legacyIds[dialect];
	if (applied.has(oldId)) {
		return legacyVersions(db, dialect, program, applied, progress);
	}
	const versions = [...program.history, ...program.upgrades];
	const recovery = recoverPriorProgress(dialect, versions, applied, progress, names);
	if (recovery) return recovery;
	const pending = nextVersions(versions, applied);
	if (progress && !progress.id.startsWith(bootstrapPrefix) && !progress.id.startsWith(nativeBootstrapPrefix))
		return pending;
	if (!applied.size) return initialVersions(dialect, versions, names, progress, program.current);
	if (pending.length && !progress) {
		await validateCurrent(db, dialect, knownSchema(versions, applied));
	}
	return pending;
}

/** 已持锁。只有历史版本、历史建库中断或需要接入的旧库进入本模块。 */
export async function upgradeExternal(
	db: MigrationConnection,
	dialect: ExternalDialect,
	state: ExternalRegistry,
	program: MigrationProgram,
	current: Schema,
	transaction?: MysqlTransaction,
) {
	const pending = await registry(db, dialect, program, state);
	await applyVersions(db, dialect, state.progress, pending, transaction);
	await validateCurrent(db, dialect, current);
}
