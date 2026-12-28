import { closeSync, constants, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";

// 与设备账本使用同一内置模块入口，兼容 Electron 的 CommonJS 主进程打包。
const { DatabaseSync: Connection } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
const queueApplicationId = 0x4b445751;

// 仅保存声明、身份索引和摘要。执行正文从 MA 的当前待办读取，结果正文由设备供核对时重交。
const schema = `
CREATE TABLE invitations (
  codeHash TEXT PRIMARY KEY, owner TEXT NOT NULL, scope TEXT NOT NULL, expiresAt INTEGER NOT NULL
) STRICT;
CREATE TABLE devices (
  deviceId TEXT PRIMARY KEY, owner TEXT NOT NULL, nameKey TEXT NOT NULL, scope TEXT NOT NULL,
  tokenHash TEXT UNIQUE NOT NULL, lastSeen INTEGER NOT NULL DEFAULT 0, ready TEXT NOT NULL DEFAULT '[]',
  revoked INTEGER NOT NULL DEFAULT 0,
  UNIQUE (owner, deviceId)
) STRICT;
CREATE UNIQUE INDEX active_device_name ON devices(owner, nameKey) WHERE revoked = 0;
CREATE TABLE turns (
  round TEXT PRIMARY KEY, owner TEXT NOT NULL, sessionId TEXT NOT NULL, turnEventId TEXT NOT NULL,
  targets TEXT NOT NULL, expiresAt INTEGER NOT NULL, watching INTEGER NOT NULL DEFAULT 1,
  UNIQUE (sessionId, turnEventId)
) STRICT;
CREATE TABLE jobs (
  jobId TEXT PRIMARY KEY, owner TEXT NOT NULL, deviceId TEXT NOT NULL,
  sessionId TEXT NOT NULL, turnEventId TEXT NOT NULL, threadId TEXT, round TEXT UNIQUE NOT NULL,
  target TEXT NOT NULL, project TEXT NOT NULL, agent TEXT NOT NULL, write INTEGER NOT NULL,
  requestEventId TEXT NOT NULL, callId TEXT NOT NULL, requestDigest TEXT NOT NULL,
  approvalRequired INTEGER NOT NULL, approved INTEGER NOT NULL DEFAULT 0,
  expiresAt INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN (
    'awaiting_approval','queued','claimed','acked','running','unknown','result','posting',
    'delivered','cancelled','expired','revoked'
  )),
  leaseHash TEXT, leaseUntil INTEGER, startedAt INTEGER,
  resultDigest TEXT, receipt TEXT UNIQUE, outputEventId TEXT,
  FOREIGN KEY (owner,deviceId) REFERENCES devices(owner,deviceId),
  FOREIGN KEY (round) REFERENCES turns(round),
  UNIQUE (sessionId,requestEventId), UNIQUE (sessionId,callId), UNIQUE (sessionId,turnEventId),
  UNIQUE (sessionId,outputEventId)
) STRICT;
CREATE INDEX jobs_by_owner ON jobs(owner,sessionId);
CREATE INDEX jobs_by_device ON jobs(deviceId,state);
CREATE UNIQUE INDEX device_busy ON jobs(deviceId) WHERE state IN ('claimed','acked','running');
CREATE INDEX jobs_timeout ON jobs(leaseUntil) WHERE leaseUntil IS NOT NULL;
CREATE INDEX jobs_deadline ON jobs(expiresAt) WHERE state IN ('awaiting_approval','queued','claimed','acked','running','unknown','result');
`;

// 通知只用于唤醒待办核对，不保存 Webhook 原文、回调密钥或声称的会话状态。
const notificationSchema = `
CREATE TABLE notifications (
  eventId TEXT PRIMARY KEY, sessionId TEXT NOT NULL, pending INTEGER NOT NULL DEFAULT 1 CHECK(pending IN (0,1))
) STRICT;
CREATE INDEX pending_notifications ON notifications(pending) WHERE pending=1;
`;

// MA 发题前保存当时允许的目标。受理后目标转入 turns，仅留身份与摘要用于去重和核验原轮。
const submissionSchema = `
ALTER TABLE turns ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0 CHECK(cancelled IN (0,1));
CREATE TABLE submissions (
  round TEXT PRIMARY KEY, owner TEXT NOT NULL, sessionId TEXT NOT NULL, clientMessageId TEXT NOT NULL,
  promptHash TEXT NOT NULL, targets TEXT, expiresAt INTEGER NOT NULL,
  UNIQUE (sessionId, clientMessageId)
) STRICT;
CREATE INDEX pending_submissions ON submissions(expiresAt) WHERE targets IS NOT NULL;
`;

/** 所有操作都在同一条连接内同步完成。先拿写锁再检查原状态，租约与时钟均不能跨 await 使用。 */
export function queueTransaction<T>(db: DatabaseSync, action: () => T): T {
	db.exec("BEGIN IMMEDIATE");
	try {
		const result = action();
		db.exec("COMMIT");
		return result;
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}

function prepareFile(file: string) {
	if (file === ":memory:") return;
	if (!file || file.includes("\u0000") || file.startsWith("file:")) throw new Error("设备队列需要独立的 SQLite 文件");
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	// POSIX 下进程关闭同一 inode 的其他描述符也会释放 SQLite 的锁。只在首次创建时自行打开文件。
	try {
		closeSync(openSync(file, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
	const stat = lstatSync(file);
	if (!stat.isFile() || stat.nlink !== 1) throw new Error("设备队列需要独立的普通文件");
	return stat;
}

export function openOwnerDatabase(file: string): DatabaseSync {
	// 独占连接从不写入，不得拿已有数据库当作调度锁。
	if (prepareFile(file)?.size !== 0) throw new Error("设备调度锁需要独立的空文件");
	return new Connection(file);
}

export function openQueueDatabase(file: string): DatabaseSync {
	prepareFile(file);
	const db = new Connection(file);
	try {
		db.exec(
			"PRAGMA busy_timeout = 1500; PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL; PRAGMA trusted_schema = OFF",
		);
		queueTransaction(db, () => {
			const appId = db.prepare("PRAGMA application_id").get()?.application_id;
			const version = db.prepare("PRAGMA user_version").get()?.user_version;
			if (appId === queueApplicationId && version === 4) return;
			if (
				appId === 0 &&
				version === 0 &&
				!db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' LIMIT 1").get()
			) {
				db.exec(schema);
				db.exec(`PRAGMA application_id = ${queueApplicationId}`);
			} else if (appId !== queueApplicationId || (version !== 1 && version !== 2 && version !== 3)) {
				throw new Error("设备队列不能使用其他数据库或未知版本");
			}
			if (version === 0 || version === 1) db.exec(notificationSchema);
			if (version !== 3) db.exec(submissionSchema);
			// 旧作业不猜测原生会话或成功状态。只允许已核实成功的作业作为续接起点。
			db.exec(`ALTER TABLE jobs ADD COLUMN previousJobId TEXT REFERENCES jobs(jobId);
				ALTER TABLE jobs ADD COLUMN resultStatus TEXT CHECK(resultStatus IN ('done','unknown','failed','cancelled'));
				CREATE UNIQUE INDEX one_continuation ON jobs(previousJobId) WHERE previousJobId IS NOT NULL
				  AND (startedAt IS NOT NULL OR state NOT IN ('expired','revoked','cancelled'));
				PRAGMA user_version = 4;`);
		});
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}
