import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
	type DeviceAgent,
	type DeviceAssignment,
	type DeviceRef,
	type DeviceResult,
	ensure,
	type Identity,
	identity,
	WorkerError,
} from "./protocol.js";

export type Entry = DeviceRef & { agent: DeviceAgent };
export type Pending = Entry & DeviceResult;

function database(dir: string, name: string) {
	const path = join(dir, name);
	const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
	try {
		const file = fstatSync(fd);
		ensure(
			file.isFile() && file.nlink === 1 && (file.mode & 0o077) === 0 && file.uid === process.getuid?.(),
			"unsafe_state",
		);
	} finally {
		closeSync(fd);
	}
	const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
	return new sqlite.DatabaseSync(path);
}

function canonicalHome() {
	try {
		return realpathSync(homedir());
	} catch (error) {
		// 服务账号可没有家目录。此时仅允许独立工作区，其他解析错误仍须阻止启动。
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

function isolated(workspace: string | undefined, state: string, homeWorkspace: boolean) {
	const root = workspace === undefined ? "" : realpathSync(workspace);
	if (workspace !== undefined) {
		const home = canonicalHome();
		ensure(root !== dirname(root) && lstatSync(root).isDirectory(), "unsafe_workspace");
		ensure(homeWorkspace ? workspace === root && root === home : root !== home, "unsafe_workspace");
	}
	mkdirSync(state, { recursive: true, mode: 0o700 });
	const dir = realpathSync(state);
	const info = lstatSync(state);
	ensure(info.isDirectory() && (info.mode & 0o077) === 0 && info.uid === process.getuid?.(), "unsafe_state");
	if (workspace !== undefined)
		ensure(
			dir !== root && !root.startsWith(dir + sep) && (homeWorkspace || !dir.startsWith(root + sep)),
			"workspace_overlaps_state",
		);
	return { root, dir, privateState: homeWorkspace ? { dir, dev: info.dev, ino: info.ino } : undefined };
}

function workspaceIdentity(path: string) {
	const info = lstatSync(path, { bigint: true });
	ensure(info.isDirectory() && realpathSync(path) === path, "workspace_changed");
	return JSON.stringify([path, String(info.dev), String(info.ino), String(info.birthtimeNs)]);
}

/** 仅在宿主已停止领单、持有实例锁时检查。待补交、开工不明和待核对记录不能随配对删除。 */
export function assertWorkerSettled(state: string): void {
	const dir = realpathSync(state);
	ensure(lstatSync(state).isDirectory() && dir === state, "unsafe_state");
	const lock = database(dir, "owner.sqlite");
	try {
		lock.exec("BEGIN EXCLUSIVE");
		const db = database(dir, "device.sqlite");
		try {
			const pending = db.prepare("SELECT 1 FROM outbox LIMIT 1").get();
			// 旧版正常拒单和明确未获开工许可也会标为 review。真正未确认的提交仍在 outbox 中。
			const unresolved = db
				.prepare("SELECT 1 FROM jobs WHERE phase NOT IN ('claimed','settled','review') LIMIT 1")
				.get();
			ensure(!pending && !unresolved, "unsettled_jobs");
		} finally {
			db.close();
		}
	} finally {
		lock.close();
	}
}

export class Journal {
	readonly workspace: string;
	readonly privateState: { dir: string; dev: number; ino: number } | undefined;
	private readonly fingerprint: string;
	private readonly lock: DatabaseSync;
	private readonly db: DatabaseSync;

	constructor(workspace: string | undefined, state: string, homeWorkspace = false) {
		const { root, dir, privateState } = isolated(workspace, state, homeWorkspace);
		this.workspace = root;
		this.privateState = privateState;
		this.fingerprint = root ? workspaceIdentity(root) : "";
		// 独立数据库的进程锁由操作系统在崩溃时释放，不用 PID 或时间推断另一个 Worker 是否死掉。
		this.lock = database(dir, "owner.sqlite");
		try {
			this.lock.exec("BEGIN EXCLUSIVE");
			this.db = database(dir, "device.sqlite");
			this.db.exec(`PRAGMA synchronous=FULL;
				PRAGMA secure_delete=ON;
				CREATE TABLE IF NOT EXISTS identity (id INTEGER PRIMARY KEY CHECK(id=1), origin TEXT, root TEXT, credential TEXT);
				CREATE TABLE IF NOT EXISTS jobs (jobId TEXT PRIMARY KEY, lease TEXT, agent TEXT, phase TEXT, receipt TEXT, digest TEXT);
				CREATE TABLE IF NOT EXISTS outbox (jobId TEXT PRIMARY KEY, status TEXT, text TEXT);
				CREATE TABLE IF NOT EXISTS retries (jobId TEXT PRIMARY KEY, retryAt INTEGER NOT NULL);`);
		} catch {
			this.lock.close();
			throw new WorkerError("state_busy_or_invalid");
		}
	}

	close() {
		this.db.close();
		this.lock.close();
	}

	verifyWorkspace() {
		ensure(this.fingerprint === workspaceIdentity(this.workspace), "workspace_changed");
	}

	load(origin: string): Identity | undefined {
		const row = this.db.prepare("SELECT * FROM identity WHERE id=1").get();
		if (!row) return;
		ensure(row.origin === origin, "pairing_scope_changed");
		if (this.fingerprint) {
			if (row.root === "") {
				// BEGIN EXCLUSIVE 排除了并发绑定。已有指纹永不因应用重连而覆盖。
				this.db.prepare("UPDATE identity SET root=? WHERE id=1 AND root=''").run(this.fingerprint);
			} else ensure(row.root === this.fingerprint, "pairing_scope_changed");
		}
		const credential: unknown = JSON.parse(String(row.credential));
		identity(credential);
		return credential;
	}

	save(origin: string, info: Identity) {
		this.db.prepare("INSERT INTO identity VALUES(1,?,?,?)").run(origin, this.fingerprint, JSON.stringify(info));
	}

	claim(entry: DeviceAssignment, creating: boolean) {
		const digest = createHash("sha256")
			.update(
				JSON.stringify([
					entry.deviceId,
					entry.project,
					entry.agent,
					entry.objective,
					entry.path,
					entry.write,
					entry.expiresAt,
					// 无续接时保持旧摘要，重领同任务不能更换父作业。
					...(entry.previousJobId ? [entry.previousJobId] : []),
					// 旧执行作业保持原摘要，重新领取的规划作业不能变成文件操作。
					...(entry.plan ? [{ plan: true }] : []),
				]),
			)
			.digest("hex");
		// 旧版本只支持编辑，保留原摘要。只有新建作业加标记，旧 Worker 也不会将它当作编辑重领。
		const createDigest = `create:${digest}`;
		const requested = creating ? createDigest : digest;
		// 换租约只更新 lease，不改首次写入方式。同一作业类型变化时拒绝新租约，正文不符仍留待核对。
		const accepted = this.db
			.prepare(`INSERT INTO jobs VALUES(?,?,?,'claimed',NULL,?)
			ON CONFLICT(jobId) DO UPDATE SET lease=excluded.lease
			WHERE jobs.phase='claimed' AND jobs.agent=excluded.agent AND jobs.digest IN (?,?)
			RETURNING digest`)
			.get(entry.jobId, entry.lease, entry.agent, requested, digest, createDigest);
		if (accepted) return accepted.digest === requested ? "claimed" : "reject";
		// 原租约已经进入待核对，保留凭据与待交证据。只允许拒绝同一内容的新租约，绝不转回可开工。
		const reviewed = this.db
			.prepare(`SELECT 1 FROM jobs WHERE jobId=? AND agent=? AND digest IN (?,?)
			AND phase='review' AND lease<>?`)
			.get(entry.jobId, entry.agent, digest, createDigest, entry.lease);
		return reviewed ? "reject" : "blocked";
	}

	// 发送 start 之前先持久占位。回执丢失或宕机时只能核对，任何新 lease 也不能让原任务二次开工。
	reserve(entry: Entry) {
		ensure(
			this.db
				.prepare("UPDATE jobs SET phase='starting' WHERE jobId=? AND lease=? AND phase='claimed'")
				.run(entry.jobId, entry.lease).changes === 1,
			"start_conflict",
		);
	}

	mark(jobId: string, phase: "started" | "review") {
		this.db.prepare("UPDATE jobs SET phase=? WHERE jobId=?").run(phase, jobId);
	}

	private atomic(work: () => void) {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			work();
			this.db.exec("COMMIT");
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
	}

	// 账本不保存请求或结果。待交结果与设备凭据分表，仅在本机私有数据库内暂存。
	stage(jobId: string, result: DeviceResult) {
		this.atomic(() => {
			this.db.prepare("INSERT INTO outbox VALUES(?,?,?)").run(jobId, result.status, result.text);
			this.defer(jobId, Date.now());
			this.db.prepare("UPDATE jobs SET phase='ready' WHERE jobId=?").run(jobId);
		});
	}

	recover() {
		for (const row of this.db.prepare("SELECT jobId FROM jobs WHERE phase IN ('starting','started')").all()) {
			this.stage(String(row.jobId), { status: "unknown", text: "任务启动或执行结果待核对，未重新执行。" });
		}
	}

	defer(jobId: string, retryAt: number) {
		this.db.prepare("INSERT OR REPLACE INTO retries (jobId, retryAt) VALUES (?,?)").run(jobId, retryAt);
	}

	pending(staging?: string): Pending | undefined {
		// 未带调度记录的旧版 outbox 优先恢复，之后按各自到期时间公平轮转。
		return this.db
			.prepare(`SELECT jobId, lease, agent, status, text FROM outbox JOIN jobs USING(jobId)
			LEFT JOIN retries USING(jobId) WHERE phase='ready' AND jobId<>? AND (retryAt IS NULL OR retryAt<=?)
			ORDER BY retryAt, jobs.rowid LIMIT 1`)
			.get(staging ?? "", Date.now()) as Pending | undefined;
	}

	// 仅在撤权且领单循环退出后使用。按原作业顺序扫描，不受重试时间影响，不把全部结果正文读入内存。
	finalPending(after: number): (Pending & { cursor: number }) | undefined {
		return this.db
			.prepare(`SELECT jobs.rowid AS cursor, jobId, lease, agent, status, text FROM jobs JOIN outbox USING(jobId)
				WHERE phase='ready' AND jobs.rowid>? ORDER BY jobs.rowid LIMIT 1`)
			.get(after) as (Pending & { cursor: number }) | undefined;
	}

	settle(jobId: string, receipt: string) {
		this.atomic(() => {
			this.db.prepare("UPDATE jobs SET phase='settled',receipt=?,lease=NULL WHERE jobId=?").run(receipt, jobId);
			this.db.prepare("DELETE FROM outbox WHERE jobId=?").run(jobId);
			this.db.prepare("DELETE FROM retries WHERE jobId=?").run(jobId);
		});
	}
}
