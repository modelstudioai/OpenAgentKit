import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { DeviceTurnRef } from "@openagentkit/device-sdk/channel";
import { z } from "zod";
import type {
	DeviceAgent,
	DeviceInfo,
	DeviceIntent,
	DeviceJob,
	DeviceNotification,
	DeviceRef,
	DeviceRenameResult,
	DeviceResult,
	DeviceScope,
	DeviceStore,
	DeviceTask,
	DeviceTurn,
} from "./contract.js";
import { DeviceError } from "./errors.js";
import { openQueueDatabase, queueTransaction } from "./queue-database.js";
import {
	DeviceAgentSchema,
	DeviceNameSchema,
	DeviceReadySchema,
	DeviceRefSchema,
	DeviceScopeSchema,
	DeviceSecretSchema,
} from "./schemas.js";

const invitationMs = 5 * 60_000;
const heartbeatMs = 45_000;
const defaultLeaseMs = 30_000;
const secret = () => randomBytes(32).toString("base64url");
const deviceNameKey = (name: string) => name.normalize("NFKC").toLowerCase();
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const id = z
	.string()
	.min(1)
	.max(256)
	.regex(/^[\w.:@+=/-]+$/);
const subject = z
	.string()
	.min(1)
	.max(512)
	.regex(/^[^\p{Cc}]+$/u);
const instant = z.number().int().positive();
const identity = {
	owner: subject,
	sessionId: id,
	turnEventId: id,
	round: id,
	expiresAt: instant,
};
const destination = {
	previousJobId: z.uuid().optional(),
	target: id,
	deviceId: z.uuid(),
	agent: DeviceAgentSchema,
	project: DeviceNameSchema,
};

const turnSchema = z.object({
	...identity,
	targets: z
		.array(z.object({ ...destination, writable: z.boolean() }))
		.min(1)
		.max(256),
});
const intentSchema = turnSchema.omit({ turnEventId: true }).extend({
	clientMessageId: z
		.string()
		.min(1)
		.max(128)
		.refine((s) => !!s.trim()),
	promptHash: digest,
});
const taskSchema = z.object({
	...identity,
	...destination,
	threadId: id.optional(),
	requestEventId: id,
	callId: id,
	requestDigest: digest,
	write: z.boolean(),
	approvalRequired: z.boolean(),
});

type Row = Record<string, SQLOutputValue>;

function checked<T>(schema: z.ZodType<T>, value: unknown): T {
	const parsed = schema.safeParse(value);
	if (!parsed.success) throw new DeviceError("invalid_request", "设备或任务参数无效");
	return parsed.data;
}
function conflict(): never {
	throw new DeviceError("conflict", "任务或授权状态已变化，请重新核对");
}
function missing(): never {
	throw new DeviceError("not_found", "设备或任务不存在");
}
function unauthorized(): never {
	throw new DeviceError("unauthorized", "设备凭据无效或已失效");
}
function deviceInfo(row: Row): DeviceInfo {
	return {
		...DeviceScopeSchema.parse(JSON.parse(String(row.scope))),
		deviceId: String(row.deviceId),
		owner: String(row.owner),
		lastSeen: Number(row.lastSeen),
		ready: DeviceReadySchema.parse(JSON.parse(String(row.ready))),
		revoked: row.revoked === 1,
	};
}

function decodeTurn(row: Row): DeviceTurn {
	return turnSchema.parse({ ...row, targets: JSON.parse(String(row.targets)) });
}

function taskOf(row: Row) {
	return taskSchema.parse({
		...row,
		previousJobId: row.previousJobId ?? undefined,
		threadId: row.threadId ?? undefined,
		write: row.write === 1,
		approvalRequired: row.approvalRequired === 1,
	});
}

function jobInfo(row: Row): DeviceJob {
	return {
		...taskOf(row),
		jobId: String(row.jobId),
		state: String(row.state),
		...(row.startedAt != null && { startedAt: Number(row.startedAt) }),
		...(row.leaseUntil != null && { leaseUntil: Number(row.leaseUntil) }),
		...(row.resultStatus && { resultStatus: row.resultStatus as DeviceResult["status"] }),
		...(row.resultDigest && { resultDigest: String(row.resultDigest) }),
		...(row.receipt && { receipt: String(row.receipt) }),
		...(row.outputEventId && { outputEventId: String(row.outputEventId) }),
	};
}

function canRun(device: DeviceInfo, agent: DeviceAgent, project: string, write: boolean) {
	return !device.revoked && device.project === project && device.agents.includes(agent) && (!write || device.write);
}
function verifyTarget(turn: DeviceTurn, task: DeviceTask) {
	const choice = turn.targets.find((item) => item.target === task.target);
	if (
		turn.owner !== task.owner ||
		turn.sessionId !== task.sessionId ||
		turn.turnEventId !== task.turnEventId ||
		task.expiresAt > turn.expiresAt ||
		!choice ||
		choice.previousJobId !== task.previousJobId ||
		choice.agent !== task.agent ||
		choice.deviceId !== task.deviceId ||
		choice.project !== task.project ||
		(task.write && !choice.writable)
	)
		throw new DeviceError("forbidden", "任务超出本轮允许的目标或权限");
}

/** 仅持有单机队列的索引与摘要。宿主在开工和提交回填前另行核对 MA 当前待办和用户权限。 */
export class DeviceQueue implements DeviceStore {
	private readonly db: DatabaseSync;
	private readonly now: () => number;
	private readonly leaseMs: number;
	constructor(file: string, options: { now?: () => number; leaseMs?: number } = {}) {
		this.now = options.now ?? Date.now;
		this.leaseMs = checked(instant, options.leaseMs ?? defaultLeaseMs);
		this.db = openQueueDatabase(file);
	}

	private readonly waiting = new Map<string, () => void>();
	close() {
		for (const wake of this.waiting.values()) wake();
		if (this.db.isOpen) this.db.close();
	}

	busyDevices(owner: string) {
		const rows = this.db
			.prepare(
				`SELECT DISTINCT deviceId FROM jobs WHERE owner=? AND state IN ('queued','claimed','acked','running','unknown')`,
			)
			.all(owner);
		return new Set(rows.map((row) => String(row.deviceId)));
	}

	online(device: DeviceInfo, now = this.now()) {
		return device.lastSeen > 0 && now - device.lastSeen < heartbeatMs;
	}

	// claim 返回空后由调度器同步登记等待。通知只提示重新领取，设备身份与权限仍由下一次事务复核。
	waitForWork(deviceId: string, timeoutMs: number, signal: AbortSignal) {
		if (this.waiting.has(deviceId)) conflict();
		if (signal.aborted || timeoutMs <= 0) return Promise.resolve();
		const busy = this.db
			.prepare(`SELECT leaseUntil FROM jobs
			WHERE deviceId=? AND state IN ('claimed','acked','running') LIMIT 1`)
			.get(deviceId);
		const delay = busy ? Math.min(timeoutMs, Number(busy.leaseUntil) - this.now()) : timeoutMs;
		return new Promise<void>((resolve) => {
			const wake = () => {
				clearTimeout(timer);
				signal.removeEventListener("abort", wake);
				this.waiting.delete(deviceId);
				resolve();
			};
			const timer = setTimeout(wake, Math.max(1, delay));
			this.waiting.set(deviceId, wake);
			signal.addEventListener("abort", wake, { once: true });
		});
	}

	private update<T>(change: (now: number, changed: Set<string>) => T): T {
		const changed = new Set<string>();
		const result = queueTransaction(this.db, () => {
			const now = checked(z.number().int().nonnegative(), this.now());
			this.expireDue(now, changed);
			return change(now, changed);
		});
		// 仅在提交后唤醒相关设备。回滚、重复或未获许可的更新不能唤醒其他轮询。
		for (const id of changed) this.waiting.get(id)?.();
		return result;
	}

	invite(owner: string, scope: DeviceScope) {
		const input = checked(DeviceScopeSchema, scope);
		checked(subject, owner);
		return this.update((now) => {
			const code = secret();
			const expiresAt = now + invitationMs;
			this.db
				.prepare("INSERT INTO invitations (codeHash,owner,scope,expiresAt) VALUES(?,?,?,?)")
				.run(hash(code), owner, JSON.stringify(input), expiresAt);
			return { code, expiresAt };
		});
	}

	pair(code: string) {
		if (!DeviceSecretSchema.safeParse(code).success) unauthorized();
		return this.update((now) => {
			const invitation = this.db
				.prepare("DELETE FROM invitations WHERE codeHash=? AND expiresAt>? RETURNING owner, scope")
				.get(hash(code), now);
			if (!invitation) unauthorized();
			const scope: DeviceScope = DeviceScopeSchema.parse(JSON.parse(String(invitation.scope)));
			const nameKey = deviceNameKey(scope.name);
			const deviceId = randomUUID();
			const token = secret();
			const saved = this.db
				.prepare(`INSERT INTO devices(deviceId, owner, nameKey, scope, tokenHash)
				VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING`)
				.run(deviceId, String(invitation.owner), nameKey, JSON.stringify(scope), hash(token));
			if (!saved.changes) conflict();
			return { deviceId, token, scope };
		});
	}

	authenticate(token: string, resultOnly = false) {
		if (!DeviceSecretSchema.safeParse(token).success) unauthorized();
		const row = this.db.prepare("SELECT * FROM devices WHERE tokenHash=?").get(hash(token));
		if (!row || (row.revoked === 1 && !resultOnly)) unauthorized();
		return deviceInfo(row);
	}

	setDefault(owner: string, deviceId: string, agent: DeviceAgent) {
		this.update(() => {
			const d = this.device(deviceId, owner);
			if (!d.agents.includes(agent)) conflict();
			const { name, project, agents, write, autoWrite } = d;
			this.db
				.prepare("UPDATE devices SET scope=? WHERE owner=? AND deviceId=? AND revoked=0")
				.run(JSON.stringify({ name, project, agents, write, autoWrite, defaultAgent: agent }), owner, deviceId);
		});
	}

	rename(owner: string, deviceId: string, expectedName: string, name: string): DeviceRenameResult {
		if (!DeviceNameSchema.safeParse(name).success) return "invalid";
		// 持写锁核对原名，避免离线重试覆盖其他改名。名称变更不推进任务或租约。
		return queueTransaction(this.db, () => {
			const row = this.db
				.prepare("SELECT scope FROM devices WHERE owner=? AND deviceId=? AND revoked=0")
				.get(owner, deviceId);
			if (!row) return "stale";
			const scope = DeviceScopeSchema.parse(JSON.parse(String(row.scope)));
			if (scope.name === name) return "renamed";
			if (scope.name !== expectedName) return "stale";
			// 由配对共用的 active_device_name 唯一索引裁决重名，冲突时两列都保持原值。
			const saved = this.db
				.prepare("UPDATE OR IGNORE devices SET scope=?,nameKey=? WHERE owner=? AND deviceId=? AND revoked=0")
				.run(JSON.stringify({ ...scope, name }), deviceNameKey(name), owner, deviceId);
			return saved.changes ? "renamed" : "duplicate";
		});
	}

	devices(owner: string) {
		return this.db.prepare("SELECT * FROM devices WHERE owner=? ORDER BY rowid").all(owner).map(deviceInfo);
	}

	private device(deviceId: string, owner?: string) {
		const row = this.db.prepare("SELECT * FROM devices WHERE deviceId=?").get(deviceId);
		if (!row || (owner !== undefined && row.owner !== owner)) missing();
		if (row.revoked === 1) unauthorized();
		return deviceInfo(row);
	}

	revoke(owner: string, deviceId: string) {
		this.update((_, changed) => {
			changed.add(deviceId);
			const revoked = this.db
				.prepare("UPDATE devices SET revoked=1,ready='[]' WHERE deviceId=? AND owner=?")
				.run(deviceId, owner);
			if (!revoked.changes) missing();
			this.db
				.prepare(`UPDATE jobs SET state='revoked',leaseUntil=NULL WHERE owner=? AND deviceId=?
				AND state IN ('awaiting_approval','queued','claimed','acked','running','unknown','result')`)
				.run(owner, deviceId);
		});
	}

	// 与降权一起撤回未开工的写任务，已签发开工许可的任务仍按原租约对账。
	private restrictToReadOnly(device: DeviceInfo, changed: Set<string>) {
		if (!device.write) return;
		const { name, project, agents, defaultAgent, deviceId, owner } = device;
		this.db
			.prepare("UPDATE devices SET scope=? WHERE deviceId=?")
			.run(JSON.stringify({ name, project, agents, defaultAgent, write: false }), deviceId);
		this.db
			.prepare(`UPDATE jobs SET state='revoked',leaseUntil=NULL WHERE owner=? AND deviceId=?
			AND write=1 AND startedAt IS NULL AND state IN ('awaiting_approval','queued','claimed','acked')`)
			.run(owner, deviceId);
		changed.add(deviceId);
	}

	heartbeat(deviceId: string, ready: DeviceAgent[], ref?: DeviceRef, readOnly?: boolean) {
		const active = checked(DeviceReadySchema, ready);
		return this.update((now, changed) => {
			const device = this.device(deviceId);
			// 设备只能主动收紧配对权限。恢复写入需要新的邀请，暂停或旧心跳不会放大权限。
			if (readOnly === true) this.restrictToReadOnly(device, changed);
			if (active.some((agent) => !device.agents.includes(agent)))
				throw new DeviceError("forbidden", "执行器不在配对范围内");
			this.db
				.prepare("UPDATE devices SET lastSeen=?,ready=? WHERE deviceId=?")
				.run(now, JSON.stringify(active), deviceId);
			if (active.length && (!this.online(device, now) || active.some((agent) => !device.ready.includes(agent))))
				changed.add(deviceId);
			if (!ref) return { cancelled: false };
			const job = this.lease(deviceId, ref);
			// 已开工后暂时离线只让执行状态变得未知。原 Worker 可以完成在途作业，
			// 但心跳不会恢复租约、签发第二次启动许可或解除取消及到期状态。
			if (job.state === "unknown" && job.startedAt !== null) return { cancelled: false };
			if (!["claimed", "acked", "running"].includes(String(job.state))) return { cancelled: true };
			this.db.prepare("UPDATE jobs SET leaseUntil=min(?,expiresAt) WHERE jobId=?").run(now + this.leaseMs, ref.jobId);
			return { cancelled: false };
		});
	}

	private checkScope(input: DeviceIntent | DeviceTurn, now: number, accepted = false) {
		if (input.expiresAt <= now || new Set(input.targets.map((t) => t.target)).size !== input.targets.length) conflict();
		for (const d of input.targets) {
			if (d.previousJobId) {
				const previous = this.lookup(d.previousJobId, input.owner);
				if (
					input.targets.length !== 1 ||
					previous.deviceId !== d.deviceId ||
					previous.agent !== d.agent ||
					previous.project !== d.project ||
					previous.sessionId !== input.sessionId ||
					previous.state !== "delivered" ||
					previous.resultStatus !== "done" ||
					!previous.outputEventId ||
					previous.startedAt === null
				)
					conflict();
				const child = this.db
					.prepare(
						`SELECT 1 FROM jobs WHERE previousJobId=? AND (startedAt IS NOT NULL OR state NOT IN ('expired','revoked','cancelled'))`,
					)
					.get(d.previousJobId);
				if (child) conflict();
			}
			// 发题后仅收紧写权限时仍须观察原调用，不能丢下 MA 待办。入队始终核对实际写权限。
			if (!canRun(this.device(d.deviceId, input.owner), d.agent, d.project, d.writable && !accepted))
				throw new DeviceError("forbidden", "候选目标超出设备授权");
		}
	}

	stage(intent: DeviceIntent) {
		const input = checked(intentSchema, intent);
		this.update((now) => {
			this.checkScope(input, now);
			if (this.db.prepare("SELECT 1 FROM turns WHERE round=?").get(input.round)) conflict();
			const created = this.db
				.prepare(`INSERT INTO submissions (round,owner,sessionId,clientMessageId,promptHash,targets,expiresAt)
				VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
				.run(
					input.round,
					input.owner,
					input.sessionId,
					input.clientMessageId,
					input.promptHash,
					JSON.stringify(input.targets),
					input.expiresAt,
				);
			if (!created.changes) conflict();
		});
	}

	/** 仅供同一次提交在尚未进入 Provider 时释放。已登记的轮次、其他请求和旧摘要都不能匹配。 */
	releaseUnsent(intent: DeviceIntent) {
		return this.update(
			() =>
				this.db
					.prepare(`DELETE FROM submissions WHERE round=? AND owner=? AND sessionId=? AND clientMessageId=?
    AND promptHash=? AND targets IS NOT NULL AND NOT EXISTS (SELECT 1 FROM turns WHERE round=submissions.round)`)
					.run(intent.round, intent.owner, intent.sessionId, intent.clientMessageId, intent.promptHash).changes === 1,
		);
	}

	pending(round?: string) {
		const rows =
			round === undefined
				? this.db.prepare("SELECT * FROM submissions WHERE targets IS NOT NULL AND expiresAt>?").all(this.now())
				: this.db.prepare("SELECT * FROM submissions WHERE round=? AND targets IS NOT NULL").all(round);
		return rows.map((row) => intentSchema.parse({ ...row, targets: JSON.parse(String(row.targets)) }));
	}

	accepted(owner: string, sessionId: string, round: string) {
		// 旧版本轮次没有 submissions，仍保留原受理身份。结束监视不等于取消。
		const row = this.db
			.prepare(`SELECT t.turnEventId,t.cancelled,s.promptHash
			FROM turns t LEFT JOIN submissions s ON t.round=s.round
			WHERE t.owner=? AND t.sessionId=? AND t.round=?`)
			.get(owner, sessionId, round);
		if (!row) return;
		return {
			turnEventId: String(row.turnEventId),
			cancelled: row.cancelled === 1,
			...(row.promptHash != null && { promptHash: String(row.promptHash) }),
		};
	}

	cancelTurn(owner: string, ref: DeviceTurnRef, beforeStartOnly = false) {
		return this.update((_, changed) => {
			const turn = this.accepted(owner, ref.sessionId, ref.round);
			if (turn?.turnEventId !== ref.turnEventId) missing();
			if (turn.cancelled) return false;
			const job = this.db.prepare("SELECT * FROM jobs WHERE round=?").get(ref.round);
			if (beforeStartOnly && job?.startedAt != null) conflict();
			if (job?.state === "posting")
				throw new DeviceError("request_pending", "原回填正在核对，暂不能确认取消", { retryable: true });
			if (job?.state === "delivered") return "completed" as const;
			if (["revoked", "expired", "cancelled"].includes(String(job?.state))) return false;
			// 与 enqueue 共用写事务。迟到的发现操作会看到 watching=0，已抢先入队的任务一并撤销。
			this.cancelRound(ref.round);
			if (job) changed.add(String(job.deviceId));
			return true;
		});
	}

	private cancelRound(round: string) {
		this.db.prepare("UPDATE turns SET watching=0,cancelled=1 WHERE round=?").run(round);
		this.db.prepare("UPDATE jobs SET state='cancelled',leaseUntil=NULL WHERE round=?").run(round);
	}

	private retireOnAcceptance(input: DeviceTurn, now: number, staged: boolean) {
		try {
			this.checkScope(input, now, staged);
			return false;
		} catch (error) {
			if (
				staged &&
				error instanceof DeviceError &&
				["unauthorized", "forbidden", "conflict", "not_found"].includes(error.code)
			)
				return true;
			throw error;
		}
	}

	remember(turn: DeviceTurn) {
		const input = checked(turnSchema, turn);
		this.update((now) => {
			const current = this.db
				.prepare("SELECT * FROM turns WHERE round=? OR (sessionId=? AND turnEventId=?)")
				.get(input.round, input.sessionId, input.turnEventId);
			if (current) {
				if (current.watching !== 1 || !isDeepStrictEqual(input, decodeTurn(current))) conflict();
				return;
			}
			const [intent] = this.pending(input.round);
			if (
				intent &&
				(intent.owner !== input.owner ||
					intent.sessionId !== input.sessionId ||
					intent.expiresAt !== input.expiresAt ||
					!isDeepStrictEqual(intent.targets, input.targets))
			)
				conflict();
			// 发题后撤权或过期仍需登记同一受理事件。关闭监视并禁止入队，恢复时不再重放旧候选。
			const retired = this.retireOnAcceptance(input, now, !!intent);
			this.db
				.prepare("INSERT INTO turns(round,owner,sessionId,turnEventId,targets,expiresAt) VALUES(?,?,?,?,?,?)")
				.run(
					input.round,
					input.owner,
					input.sessionId,
					input.turnEventId,
					JSON.stringify(input.targets),
					input.expiresAt,
				);
			this.db.prepare("UPDATE submissions SET targets=NULL WHERE round=?").run(input.round);
			if (retired) this.cancelRound(input.round);
		});
	}

	turns() {
		return this.update(() =>
			this.db.prepare("SELECT * FROM turns WHERE watching=1 ORDER BY rowid").all().map(decodeTurn),
		);
	}

	forget(round: string) {
		this.update(() => {
			this.db.prepare("UPDATE turns SET watching=0 WHERE round=?").run(round);
		});
	}

	acceptNotification(eventId: string, sessionId: string) {
		checked(id, eventId);
		checked(id, sessionId);
		// 先提交去重索引，再唤醒消费。此处不经过作业过期或派单逻辑。
		return queueTransaction(this.db, () => {
			const accepted = this.db
				.prepare("INSERT INTO notifications(eventId,sessionId) VALUES(?,?) ON CONFLICT(eventId) DO NOTHING")
				.run(eventId, sessionId);
			if (accepted.changes === 1) return true;
			const previous = this.db.prepare("SELECT sessionId FROM notifications WHERE eventId=?").get(eventId);
			if (previous?.sessionId !== sessionId) throw new DeviceError("conflict", "通知编号已关联其他会话");
			return false;
		});
	}

	notifications(limit = 100): DeviceNotification[] {
		checked(z.number().int().min(1).max(1000), limit);
		return this.db
			.prepare("SELECT eventId,sessionId FROM notifications WHERE pending=1 ORDER BY rowid LIMIT ?")
			.all(limit)
			.map((row) => ({ eventId: String(row.eventId), sessionId: String(row.sessionId) }));
	}

	completeNotification(eventId: string) {
		checked(id, eventId);
		// 只标记这一条，核对期间同会话收到的新通知仍需独立消费。
		this.db.prepare("UPDATE notifications SET pending=0 WHERE eventId=? AND pending=1").run(eventId);
	}

	private existingTask(task: DeviceTask) {
		const old = this.db
			.prepare("SELECT * FROM jobs WHERE round=? OR (sessionId=? AND (requestEventId=? OR callId=? OR turnEventId=?))")
			.get(task.round, task.sessionId, task.requestEventId, task.callId, task.turnEventId);
		if (!old) return;
		if (old.owner !== task.owner) missing();
		if (!isDeepStrictEqual({ ...task, threadId: task.threadId, previousJobId: task.previousJobId }, taskOf(old)))
			conflict();
		return jobInfo(old);
	}

	private verifyContinuation(task: DeviceTask) {
		if (!task.previousJobId) return;
		const parent = this.lookup(task.previousJobId, task.owner);
		if ((parent.threadId ?? "thrd_main") !== (task.threadId ?? "thrd_main")) conflict();
	}

	enqueue(task: DeviceTask) {
		const t = checked(taskSchema, task);
		t.approvalRequired ||= t.write;
		const initialState = t.approvalRequired ? "awaiting_approval" : "queued";
		const job = this.update((now, changed) => {
			const old = this.existingTask(t);
			if (old) return old;
			const turn = this.db
				.prepare("SELECT * FROM turns WHERE round=? AND owner=? AND watching=1")
				.get(t.round, t.owner);
			if (!turn) missing();
			if (t.expiresAt <= now) conflict();
			verifyTarget(decodeTurn(turn), t);
			this.verifyContinuation(t);
			const device = this.device(t.deviceId, t.owner);
			if (!canRun(device, t.agent, t.project, t.write)) {
				// 原轮次允许写入，但设备在请求到达前已降权。先提交取消，再报告冲突，避免反复发现。
				this.cancelRound(t.round);
				return null;
			}
			const jobId = randomUUID();
			this.db
				.prepare(`INSERT INTO jobs(jobId,owner,deviceId,sessionId,turnEventId,threadId,round,target,project,
				agent,write,requestEventId,callId,requestDigest,approvalRequired,expiresAt,state,previousJobId) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
				.run(
					jobId,
					t.owner,
					t.deviceId,
					t.sessionId,
					t.turnEventId,
					t.threadId ?? null,
					t.round,
					t.target,
					t.project,
					t.agent,
					Number(t.write),
					t.requestEventId,
					t.callId,
					t.requestDigest,
					Number(t.approvalRequired),
					t.expiresAt,
					initialState,
					t.previousJobId ?? null,
				);
			// 自动写入候选只唤醒对应设备。审批仍须由本次领取的宿主复核和事务共同完成。
			if (!t.approvalRequired || (t.write && device.autoWrite)) changed.add(t.deviceId);
			return jobInfo(this.lookup(jobId, t.owner));
		});
		if (!job) conflict();
		return job;
	}

	private lookup(jobId: string, owner?: string) {
		const row = this.db.prepare("SELECT * FROM jobs WHERE jobId=?").get(jobId);
		if (!row || (owner !== undefined && row.owner !== owner)) missing();
		return row;
	}

	job(owner: string, jobId: string) {
		return this.update(() => jobInfo(this.lookup(jobId, checked(subject, owner))));
	}

	jobForTurn(owner: string, turn: DeviceTurnRef) {
		return this.update(() => {
			const row = this.db
				.prepare("SELECT * FROM jobs WHERE round=? AND owner=? AND sessionId=?")
				.get(turn.round, owner, turn.sessionId);
			return row && row.turnEventId === turn.turnEventId ? jobInfo(row) : undefined;
		});
	}

	jobs(owner: string, sessionId?: string) {
		return this.update(() => {
			const rows =
				sessionId === undefined
					? this.db.prepare("SELECT * FROM jobs WHERE owner=? ORDER BY rowid").all(owner)
					: this.db.prepare("SELECT * FROM jobs WHERE owner=? AND sessionId=? ORDER BY rowid").all(owner, sessionId);
			return rows.map(jobInfo);
		});
	}

	approve(owner: string, jobId: string) {
		return this.update((_, changed) => {
			const old = this.lookup(jobId, checked(subject, owner));
			if (old.state !== "awaiting_approval") conflict();
			const task = taskOf(old);
			if (!canRun(this.device(task.deviceId, owner), task.agent, task.project, task.write)) conflict();
			this.db.prepare("UPDATE jobs SET state='queued',approved=1 WHERE jobId=?").run(jobId);
			changed.add(String(old.deviceId));
			return jobInfo(this.lookup(jobId, owner));
		});
	}

	cancel(owner: string, jobId: string) {
		return this.update((_, changed) => {
			const old = this.lookup(jobId, checked(subject, owner));
			if (old.state === "cancelled") return jobInfo(old);
			if (["posting", "delivered", "revoked", "expired"].includes(String(old.state))) conflict();
			this.cancelRound(String(old.round));
			changed.add(String(old.deviceId));
			return jobInfo(this.lookup(jobId, owner));
		});
	}

	/** autoJobId 只来自受信宿主当次复核。仅当领到该写任务时批准，开工前租约过期须重审。 */
	claim(deviceId: string, supportsResume = false, autoJobId?: string) {
		return this.update((now) => {
			const device = this.device(deviceId);
			if (!this.online(device, now) || !device.ready.length) return null;
			const lease = secret();
			// approved=2 只绑定本次实际领取的作业和租约。若领到队首其他任务，候选仍须等待审批。
			const candidate = device.write && device.autoWrite === true && typeof autoJobId === "string" ? autoJobId : null;
			const row = this.db
				.prepare(`UPDATE jobs SET state='claimed',leaseHash=?,leaseUntil=min(?,expiresAt),
				approved=CASE WHEN state='awaiting_approval' THEN 2 ELSE approved END
				WHERE jobId=(
					SELECT jobId FROM jobs WHERE deviceId=? AND owner=?
					AND ((state='queued' AND (approvalRequired=0 OR approved=1))
						OR (state='awaiting_approval' AND write=1 AND approvalRequired=1 AND jobId=?))
					AND (previousJobId IS NULL OR ?=1) AND project=? AND (write=0 OR ?=1)
					AND agent IN (SELECT value FROM json_each(?)) AND expiresAt>?
					AND NOT EXISTS (SELECT 1 FROM jobs WHERE deviceId=? AND state IN ('claimed','acked','running'))
					ORDER BY rowid LIMIT 1
				) RETURNING jobId`)
				.get(
					hash(lease),
					now + this.leaseMs,
					deviceId,
					device.owner,
					candidate,
					Number(supportsResume === true),
					device.project,
					Number(device.write),
					JSON.stringify(device.ready),
					now,
					deviceId,
				);
			return row ? { jobId: String(row.jobId), lease } : null;
		});
	}

	private lease(deviceId: string, ref: DeviceRef) {
		checked(DeviceRefSchema, { jobId: ref.jobId, lease: ref.lease });
		const row = this.lookup(ref.jobId);
		if (row.deviceId !== deviceId) missing();
		if (row.leaseHash !== hash(ref.lease)) conflict();
		return row;
	}

	acknowledge(deviceId: string, ref: DeviceRef) {
		this.update(() => {
			this.device(deviceId);
			const row = this.lease(deviceId, ref);
			if (row.state === "acked") return;
			if (row.state !== "claimed") conflict();
			this.db.prepare("UPDATE jobs SET state='acked' WHERE jobId=?").run(ref.jobId);
		});
	}

	/** 仅原设备、开工前的当前租约可拒绝不支持的作业，避免反复重领同一不可执行目标。 */
	reject(deviceId: string, ref: DeviceRef, resultDigest: string) {
		checked(digest, resultDigest);
		return this.update((_, changed) => {
			this.device(deviceId);
			const row = this.lease(deviceId, ref);
			if (row.startedAt !== null) conflict();
			if (row.state === "claimed") {
				changed.add(deviceId);
				this.db
					.prepare("UPDATE jobs SET state='result',leaseUntil=NULL,resultDigest=?,receipt=? WHERE jobId=?")
					.run(resultDigest, randomUUID(), ref.jobId);
			} else if (row.resultDigest !== resultDigest) conflict();
			return jobInfo(this.lookup(ref.jobId));
		});
	}

	start(deviceId: string, ref: DeviceRef) {
		this.update((now) => {
			const device = this.device(deviceId);
			const row = this.lease(deviceId, ref);
			if (row.state !== "acked" || Number(row.leaseUntil) <= now || Number(row.expiresAt) <= now) conflict();
			const task = taskOf(row);
			const autoApproved = row.approved === 2 && task.write && device.autoWrite === true;
			if (task.approvalRequired && row.approved !== 1 && !autoApproved) conflict();
			if (
				!this.online(device, now) ||
				!device.ready.includes(task.agent) ||
				!canRun(device, task.agent, task.project, task.write)
			)
				conflict();
			const turn = this.db.prepare("SELECT * FROM turns WHERE round=?").get(task.round);
			if (!turn) conflict();
			verifyTarget(decodeTurn(turn), task);
			// 许可响应丢失也不可再签发。开工后只允许续租、核对或回报。
			this.db
				.prepare("UPDATE jobs SET state='running',startedAt=?,leaseUntil=min(?,expiresAt) WHERE jobId=?")
				.run(now, now + this.leaseMs, ref.jobId);
		});
	}

	result(deviceId: string, ref: DeviceRef, resultDigest: string, status?: DeviceResult["status"]) {
		checked(digest, resultDigest);
		return this.update((_, changed) => {
			const old = this.lease(deviceId, ref);
			if (old.startedAt === null) conflict();
			if (old.resultDigest !== null) {
				if (old.resultDigest !== resultDigest || (old.resultStatus != null && status !== old.resultStatus)) conflict();
				return jobInfo(old);
			}
			// 原租约曾开工才可确认迟到结果。取消、撤权及过期只作对账，绝不能恢复到可回填。
			const next = old.state === "running" || old.state === "unknown" ? "result" : String(old.state);
			if (!["result", "cancelled", "revoked", "expired"].includes(next)) conflict();
			this.db
				.prepare("UPDATE jobs SET state=?,leaseUntil=NULL,resultDigest=?,receipt=?,resultStatus=? WHERE jobId=?")
				.run(next, resultDigest, randomUUID(), status ?? null, ref.jobId);
			changed.add(deviceId);
			return jobInfo(this.lookup(ref.jobId));
		});
	}

	posting(jobId: string, resultDigest: string) {
		checked(digest, resultDigest);
		// 只有成功抢到 posting 的调用方能发起一次 MA 写入。进程崩溃和响应未知只查原回执。
		return this.update(
			() =>
				this.db
					.prepare("UPDATE jobs SET state='posting' WHERE jobId=? AND state='result' AND resultDigest=?")
					.run(jobId, resultDigest).changes === 1,
		);
	}

	delivered(jobId: string, outputEventId: string) {
		checked(id, outputEventId);
		this.update(() => {
			const old = this.lookup(jobId);
			if (old.state === "delivered" && old.outputEventId === outputEventId) return;
			if (old.state !== "posting") conflict();
			const saved = this.db
				.prepare("UPDATE OR IGNORE jobs SET state='delivered',outputEventId=? WHERE jobId=?")
				.run(outputEventId, jobId);
			if (!saved.changes) conflict();
		});
	}

	expire(jobId: string) {
		this.update((_, changed) => {
			const row = this.db
				.prepare(`UPDATE jobs SET state='expired',leaseUntil=NULL WHERE jobId=?
				AND state IN ('awaiting_approval','queued','claimed','acked','running','unknown','result') RETURNING deviceId`)
				.get(jobId);
			if (row) changed.add(String(row.deviceId));
		});
	}

	private expireDue(now: number, changed: Set<string>) {
		this.db.prepare("DELETE FROM invitations WHERE expiresAt<=?").run(now);
		// 已受理但尚无作业的轮次也需要一个可跨重启查询的终态。不能覆盖已结束的正常纯文本回复。
		this.db
			.prepare(`UPDATE turns SET cancelled=1,watching=0 WHERE expiresAt<=? AND watching=1
			AND NOT EXISTS (SELECT 1 FROM jobs WHERE jobs.round=turns.round)`)
			.run(now);
		// 已发起的 MA 请求可能晚于任务有效期获得回执，保留只读对账入口。
		this.db
			.prepare(`UPDATE turns SET watching=0 WHERE expiresAt<=? AND watching=1
			AND NOT EXISTS (SELECT 1 FROM jobs WHERE jobs.round=turns.round AND state='posting')`)
			.run(now);
		const expired = this.db
			.prepare(`UPDATE jobs SET state='expired',leaseUntil=NULL WHERE expiresAt<=?
			AND state IN ('awaiting_approval','queued','claimed','acked','running','unknown','result') RETURNING deviceId`)
			.all(now);
		// 开工前租约丢失须重新核验自动写入。人工批准绑定作业，可在重领时沿用。
		const requeued = this.db
			.prepare(`UPDATE jobs SET leaseHash=NULL,leaseUntil=NULL,
			state=CASE WHEN approved=2 THEN 'awaiting_approval' ELSE 'queued' END,
			approved=CASE WHEN approved=2 THEN 0 ELSE approved END
			WHERE state IN ('claimed','acked') AND leaseUntil<=? RETURNING deviceId`)
			.all(now);
		const unknown = this.db
			.prepare(
				"UPDATE jobs SET state='unknown',leaseUntil=NULL WHERE state='running' AND leaseUntil<=? RETURNING deviceId",
			)
			.all(now);
		for (const rows of [expired, requeued, unknown]) for (const row of rows) changed.add(String(row.deviceId));
	}

	sweep() {
		this.update(() => {});
	}
}
