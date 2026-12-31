import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import type { DeviceScope, DeviceTask, DeviceTurn } from "../src/contract.js";
import { acquireScheduler, DeviceQueue } from "../src/index.js";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const requestDigest = digest("private command -- never stored");
const resultDigest = digest("private result -- never stored");
const owner = "owner-a";
const scope: DeviceScope = {
	name: "MacBook",
	project: "demo",
	agents: ["codex", "qoder"],
	defaultAgent: "codex",
	write: true,
};

function sandbox() {
	const dir = mkdtempSync(join(tmpdir(), "device-queue-"));
	const file = join(dir, "queue.sqlite");
	const open = new Set<DeviceQueue>();
	const time = { value: 1_000_000 };
	const connect = () => {
		const instance = new DeviceQueue(file, { now: () => time.value, leaseMs: 100 });
		open.add(instance);
		return instance;
	};
	onTestFinished(() => {
		for (const q of open) q.close();
		rmSync(dir, { recursive: true, force: true });
	});
	return { dir, file, time, connect };
}

async function schedulerProcess(dir: string) {
	const child = spawn(
		process.execPath,
		[
			"--import",
			"tsx",
			"--input-type=module",
			"-e",
			`
		import {acquireScheduler} from "./src/server.ts";
		try {
			const release = acquireScheduler(process.argv[1]);
			process.stdin.resume();
			process.stdin.once("end", release);
			console.log("active");
		} catch(error) {
			if(error.code!=="conflict") throw error;
			console.log("busy");
		}
	`,
			dir,
		],
		{ cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: ["pipe", "pipe", "inherit"] },
	);
	const exited = once(child, "exit");
	onTestFinished(() => {
		if (child.exitCode === null && child.signalCode === null) child.kill();
	});
	const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	return { child, exited, status: (await output.next()).value };
}

it("同目录调度器互斥，重复打开不丢锁，主动释放和崩溃后均能接管", async () => {
	const { dir, connect } = sandbox();
	const release = acquireScheduler(dir);
	onTestFinished(release);
	expect(() => acquireScheduler(dir)).toThrowError(expect.objectContaining({ code: "conflict" }));
	const sibling = acquireScheduler(join(dir, "other"));
	sibling();
	// 调度锁与原队列分开，两个连接仍能依次完成同一项邀请和配对。
	const invite = connect().invite(owner, scope);
	expect(connect().pair(invite.code).scope).toEqual(scope);
	const blocked = await schedulerProcess(dir);
	expect(blocked.status).toBe("busy");
	await blocked.exited;
	release();
	const active = await schedulerProcess(dir);
	expect(active.status).toBe("active");
	release();
	expect(() => acquireScheduler(dir)).toThrowError(expect.objectContaining({ code: "conflict" }));
	active.child.kill("SIGKILL");
	await active.exited;
	const recovered = acquireScheduler(dir);
	recovered();
}, 15000);

function fixture(pairing: DeviceScope = scope) {
	const { file, time, connect } = sandbox();
	const q = connect();
	const invite = q.invite(owner, pairing);
	const device = q.pair(invite.code);
	const { deviceId } = device;
	const turn: DeviceTurn = {
		owner,
		sessionId: "session",
		turnEventId: "user",
		round: "round",
		expiresAt: time.value + 300_000,
		targets: [{ target: "selected", deviceId, project: "demo", agent: "codex", writable: true }],
	};
	const task: DeviceTask = {
		owner,
		sessionId: turn.sessionId,
		turnEventId: turn.turnEventId,
		round: turn.round,
		expiresAt: turn.expiresAt,
		deviceId,
		project: "demo",
		agent: "codex",
		target: "selected",
		write: false,
		approvalRequired: false,
		requestDigest,
		requestEventId: "request",
		callId: "call",
	};
	q.heartbeat(deviceId, ["codex"]);
	q.remember(turn);
	const running = () => {
		const job = q.enqueue(task);
		const ref = q.claim(deviceId)!;
		q.acknowledge(deviceId, ref);
		q.start(deviceId, ref);
		return { ref, job };
	};
	return { q, time, file, connect, invite, device, deviceId, task, turn, running };
}

it("只在专用数据库建账，拒绝主库、链向其他文件和未来版本", () => {
	const { file, connect } = sandbox();
	const other = new DatabaseSync(file);
	other.exec("CREATE TABLE private_data(id INTEGER)");
	other.close();
	expect(connect).toThrow("其他数据库");
	const link = `${file}.link`;
	if (process.platform !== "win32") {
		symlinkSync(file, link);
		expect(() => new DeviceQueue(link)).toThrow();
	}
	const verify = new DatabaseSync(file);
	expect(verify.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()).toEqual([{ name: "private_data" }]);
	verify.exec("DROP TABLE private_data; PRAGMA user_version=99");
	verify.close();
	expect(connect).toThrow("未知版本");
});

it.each([1, 2, 3])("v%d 设备侧库原位升级，按外层通知编号去重，重启后仍保留未完成的同会话通知", (version) => {
	const { q, connect, file, device, turn, task } = fixture();
	const job = q.enqueue(task);
	q.close();
	// 还原旧版表结构与版本，保留真实配对、授权轮次及排队中的作业。
	const previous = new DatabaseSync(file);
	previous.exec(
		"DROP INDEX one_continuation; ALTER TABLE jobs DROP COLUMN previousJobId; ALTER TABLE jobs DROP COLUMN resultStatus",
	);
	if (version !== 3) previous.exec("DROP TABLE submissions; ALTER TABLE turns DROP COLUMN cancelled");
	if (version === 1) previous.exec("DROP TABLE notifications");
	previous.exec(`PRAGMA user_version=${version}`);
	previous.close();
	const first = connect(),
		second = connect();
	expect(first.authenticate(device.token).deviceId).toBe(device.deviceId);
	expect(first.turns()).toEqual([turn]);
	expect(first.acceptNotification("evt-1", turn.sessionId)).toBe(true);
	expect(second.acceptNotification("evt-1", turn.sessionId)).toBe(false);
	expect(() => second.acceptNotification("evt-1", "other")).toThrowError(expect.objectContaining({ code: "conflict" }));
	expect(() => first.acceptNotification("", turn.sessionId)).toThrowError(
		expect.objectContaining({ code: "invalid_request" }),
	);
	expect(first.acceptNotification("evt-2", turn.sessionId)).toBe(true);
	expect(second.notifications(1)).toEqual([{ eventId: "evt-1", sessionId: turn.sessionId }]);
	second.completeNotification("evt-1");
	first.close();
	second.close();
	const reopened = connect();
	expect(reopened.acceptNotification("evt-1", turn.sessionId)).toBe(false);
	expect(reopened.notifications()).toEqual([{ eventId: "evt-2", sessionId: turn.sessionId }]);
	reopened.completeNotification("evt-2");
	expect(reopened.notifications()).toEqual([]);
	expect(reopened.job(owner, job.jobId)).toEqual(job);
});

it("无作业轮次到期后停止监听且关闭回执可跨重启查询", () => {
	const { q, time, turn, connect } = fixture();
	time.value = turn.expiresAt;
	expect(q.turns()).toHaveLength(0);
	expect(connect().accepted(owner, turn.sessionId, turn.round)?.cancelled).toBe(true);
});

it("一次性限时配对、同名设备隔离、撤销后只能核对迟到回执", () => {
	const { q, time, connect, invite, device, deviceId } = fixture();
	const peer = connect();
	expect(() => peer.pair(invite.code)).toThrowError(expect.objectContaining({ code: "unauthorized" }));
	const other = peer.pair(q.invite("other", scope).code);
	expect(peer.authenticate(other.token)).toMatchObject({ owner: "other", ready: [], lastSeen: 0 });
	expect(() => q.revoke(owner, other.deviceId)).toThrowError(expect.objectContaining({ code: "not_found" }));
	expect(q.devices(owner)).toHaveLength(1);
	expect(() => q.heartbeat(deviceId, ["qwenwork"])).toThrowError(expect.objectContaining({ code: "forbidden" }));
	expect(q.devices(owner)[0]?.ready).toEqual(["codex"]);
	const expired = q.invite(owner, { ...scope, name: "second" });
	time.value = expired.expiresAt;
	expect(() => q.pair(expired.code)).toThrowError(expect.objectContaining({ code: "unauthorized" }));
	peer.revoke(owner, deviceId);
	expect(() => q.authenticate(device.token)).toThrowError(expect.objectContaining({ code: "unauthorized" }));
	expect(q.authenticate(device.token, true)).toMatchObject({ deviceId, revoked: true, ready: [] });
	expect(() => q.heartbeat(deviceId, ["codex"])).toThrow();
	expect(() => q.claim(deviceId)).toThrow();
	expect(q.pair(q.invite(owner, scope).code).deviceId).not.toBe(deviceId);
});

it("改名只更新设备名，重启后保留授权、就绪状态和在途作业，迟到的写入不能覆盖新名称", () => {
	const { q, connect, device, deviceId, running } = fixture({ ...scope, autoWrite: true });
	const { ref, job } = running();
	q.setDefault(owner, deviceId, "qoder");
	const before = q.authenticate(device.token);
	const active = q.job(owner, job.jobId);
	expect(q.rename(owner, deviceId, scope.name, "MacBook 新")).toBe("renamed");
	q.close();
	const peer = connect();
	expect(peer.rename(owner, deviceId, scope.name, "MacBook 新")).toBe("renamed");
	expect(peer.rename(owner, deviceId, scope.name, "覆盖")).toBe("stale");
	expect(peer.authenticate(device.token)).toEqual({ ...before, name: "MacBook 新" });
	expect(peer.job(owner, job.jobId)).toEqual(active);
	expect(peer.result(deviceId, ref, resultDigest).state).toBe("result");
});

it("改名与配对共用本人有效设备的唯一索引，非法名称、跨成员和已撤权操作不改写", () => {
	const { q, device, deviceId } = fixture();
	const occupied = { ...scope, name: "福-Mini" };
	const other = q.pair(q.invite(owner, occupied).code);
	q.pair(q.invite("other", occupied).code);
	for (const name of ["", " .", "..", "A/B", "a".repeat(65)])
		expect(q.rename(owner, deviceId, scope.name, name)).toBe("invalid");
	expect(q.rename("other", deviceId, scope.name, "新")).toBe("stale");
	// U+FA1B 是“福”的兼容表意文字，配对和改名都按 NFKC 后的小写名称去重。
	const name = "\uFA1B-mini";
	expect(q.rename(owner, deviceId, scope.name, name)).toBe("duplicate");
	expect(q.authenticate(device.token).name).toBe(scope.name);
	q.revoke(owner, other.deviceId);
	expect(q.rename(owner, other.deviceId, occupied.name, "新")).toBe("stale");
	expect(q.rename(owner, deviceId, scope.name, name)).toBe("renamed");
	expect(q.rename(owner, deviceId, name, "福-MINI")).toBe("renamed");
	expect(q.authenticate(device.token).name).toBe("福-MINI");
	expect(() => q.pair(q.invite(owner, occupied).code)).toThrowError(expect.objectContaining({ code: "conflict" }));
	expect(q.pair(q.invite(owner, scope).code).deviceId).not.toBe(deviceId);
});

it("原设备、项目、执行器、可写范围和请求摘要必须一致，重复投递复用原作业", () => {
	const { q, connect, task, turn, deviceId } = fixture();
	const b = q.pair(q.invite(owner, { ...scope, name: "mini" }).code);
	const c = q.pair(q.invite("other", scope).code);
	q.heartbeat(b.deviceId, ["codex"]);
	q.heartbeat(c.deviceId, ["codex"]);
	const changed = { ...turn, targets: [{ ...turn.targets[0]!, deviceId: b.deviceId }] };
	expect(() => q.remember(changed)).toThrow();
	for (const mismatch of [
		{ owner: "other" },
		{ sessionId: "foreign" },
		{ target: "foreign" },
		{ turnEventId: "old" },
		{ deviceId: b.deviceId },
		{ agent: "qoder" as const },
		{ project: "other" },
		{ expiresAt: turn.expiresAt + 1 },
	])
		expect(() => q.enqueue({ ...task, ...mismatch })).toThrow();
	const job = q.enqueue({ ...task, threadId: "thrd_main" });
	const peer = connect();
	expect(peer.enqueue({ ...task, threadId: "thrd_main" }).jobId).toBe(job.jobId);
	expect(() => peer.enqueue({ ...task, threadId: "thrd_other" })).toThrow();
	expect(() => peer.enqueue({ ...task, threadId: "thrd_main", requestDigest: digest("other") })).toThrow();
	expect(() => peer.enqueue({ ...task, callId: "different" })).toThrow();
	expect(peer.claim(c.deviceId)).toBeNull();
	expect(peer.claim(b.deviceId)).toBeNull();
	expect(peer.jobs("other")).toEqual([]);
	expect(peer.jobs(owner, "foreign")).toEqual([]);
	expect(() => peer.job("other", job.jobId)).toThrowError(expect.objectContaining({ code: "not_found" }));
	expect(() => peer.cancel("other", job.jobId)).toThrowError(expect.objectContaining({ code: "not_found" }));
	const ref = q.claim(deviceId)!;
	expect(() => peer.acknowledge(b.deviceId, ref)).toThrow();
	expect(peer.claim(deviceId)).toBeNull();
});

it.each(["awaiting_approval", "queued", "claimed", "acked"])("只读降权撤回尚未开工的写任务（%s）", (state) => {
	const { q, connect, deviceId, task, turn } = fixture();
	const { jobId } = q.enqueue({ ...task, write: true });
	if (state !== "awaiting_approval") q.approve(owner, jobId);
	const ref = state === "claimed" || state === "acked" ? q.claim(deviceId)! : undefined;
	if (ref && state === "acked") q.acknowledge(deviceId, ref);
	expect(q.job(owner, jobId).state).toBe(state);
	q.remember({ ...turn, round: "read", turnEventId: "next" });
	const read = q.enqueue({ ...task, round: "read", turnEventId: "next", requestEventId: "req2", callId: "call2" });

	const peer = connect();
	expect(peer.heartbeat(deviceId, ["codex"], ref, true).cancelled).toBe(!!ref);
	expect(q.job(owner, jobId)).toMatchObject({ state: "revoked" });
	expect(q.job(owner, jobId).leaseUntil).toBeUndefined();
	expect(() => q.approve(owner, jobId)).toThrowError(expect.objectContaining({ code: "conflict" }));
	if (ref) expect(() => q.start(deviceId, ref)).toThrow();
	q.heartbeat(deviceId, ["codex"], undefined, false);
	expect(connect().devices(owner)[0]?.write).toBe(false);
	expect(q.claim(deviceId)?.jobId).toBe(read.jobId);
});

it("只读降权保留已开工写任务的原租约和幂等回执", () => {
	const { q, deviceId, task } = fixture();
	const { jobId } = q.enqueue({ ...task, write: true });
	q.approve(owner, jobId);
	const ref = q.claim(deviceId)!;
	q.acknowledge(deviceId, ref);
	q.start(deviceId, ref);
	expect(q.heartbeat(deviceId, ["codex"], ref, true).cancelled).toBe(false);
	expect(q.job(owner, jobId).state).toBe("running");
	const result = q.result(deviceId, ref, resultDigest);
	expect(result.state).toBe("result");
	expect(q.result(deviceId, ref, resultDigest)).toEqual(result);
	expect(q.claim(deviceId)).toBeNull();
});

it("相同会话不同轮次独立；只读快照禁止将任务升级为写入", () => {
	const { q, turn, task } = fixture();
	const readonly = {
		...turn,
		round: "second",
		turnEventId: "next",
		targets: [{ ...turn.targets[0]!, writable: false }],
	};
	q.remember(readonly);
	expect(q.turns()).toEqual([turn, readonly]);
	const next = { ...task, round: "second", turnEventId: "next", requestEventId: "req2", callId: "call2" };
	expect(() => q.enqueue({ ...next, write: true })).toThrowError(expect.objectContaining({ code: "forbidden" }));
	const first = q.enqueue(task);
	expect(() => q.enqueue({ ...next, callId: task.callId })).toThrow();
	expect(() => q.enqueue({ ...next, requestEventId: task.requestEventId })).toThrow();
	const other = q.enqueue(next);
	expect(q.jobs(owner, task.sessionId).map((j) => j.jobId)).toEqual([first.jobId, other.jobId]);
	q.forget("second");
	expect(q.turns()).toEqual([turn]);
	expect(() => q.remember(readonly)).toThrow();
});

it.each([false, true])("跨连接的轮次取消覆盖派单前后，两种顺序都不能开工（已入队=%s）", (enqueued) => {
	const { q, connect, turn, task, deviceId } = fixture();
	const peer = connect();
	const ref = { sessionId: turn.sessionId, round: turn.round, turnEventId: turn.turnEventId };
	expect(() => peer.cancelTurn("other", ref)).toThrow();
	expect(() => peer.cancelTurn(owner, { ...ref, turnEventId: "other" })).toThrow();
	const job = enqueued ? q.enqueue(task) : undefined;
	const lease = q.claim(deviceId);
	if (lease) q.acknowledge(deviceId, lease);
	expect(peer.cancelTurn(owner, ref)).toBe(true);
	expect(peer.cancelTurn(owner, ref)).toBe(false);
	expect(q.turns()).toEqual([]);
	if (job && lease) {
		expect(q.job(owner, job.jobId).state).toBe("cancelled");
		expect(() => q.start(deviceId, lease)).toThrow();
	} else expect(() => q.enqueue(task)).toThrow();
	expect(() => connect().remember(turn)).toThrow();
	expect(q.claim(deviceId)).toBeNull();
});

it("写入必须获批准、先 ACK 再开工，过期心跳和执行器变化阻止启动", () => {
	const { q, deviceId, task, time } = fixture();
	const job = q.enqueue({ ...task, write: true, approvalRequired: false });
	expect(job.state).toBe("awaiting_approval");
	expect(q.claim(deviceId)).toBeNull();
	expect(q.claim(deviceId, false, job.jobId)).toBeNull();
	expect(() => q.approve("other", job.jobId)).toThrowError(expect.objectContaining({ code: "not_found" }));
	q.approve(owner, job.jobId);
	time.value += 45_000;
	expect(q.claim(deviceId)).toBeNull();
	q.heartbeat(deviceId, ["qoder"]);
	expect(q.claim(deviceId)).toBeNull();
	q.heartbeat(deviceId, ["codex"]);
	const ref = q.claim(deviceId)!;
	expect(() => q.start(deviceId, ref)).toThrow();
	expect(() => q.result(deviceId, ref, resultDigest)).toThrow();
	q.acknowledge(deviceId, ref);
	q.acknowledge(deviceId, ref);
	q.heartbeat(deviceId, ["qoder"]);
	expect(() => q.start(deviceId, ref)).toThrow();
	q.heartbeat(deviceId, ["codex"]);
	q.start(deviceId, ref);
	expect(() => q.start(deviceId, ref)).toThrow();
});

it("领到人工批准的队首作业不预批其他写入，重领保留人工审批", () => {
	const { q, time, deviceId, device, task, turn } = fixture({ ...scope, autoWrite: true });
	q.setDefault(owner, deviceId, "qoder");
	expect(q.authenticate(device.token)).toMatchObject({ defaultAgent: "qoder", autoWrite: true });
	const manual = q.enqueue({ ...task, write: true });
	q.approve(owner, manual.jobId);
	const next = { round: "next", turnEventId: "next" };
	q.remember({ ...turn, ...next });
	const candidate = q.enqueue({ ...task, ...next, requestEventId: "req2", callId: "call2", write: true });
	expect(q.claim(deviceId, false, candidate.jobId)?.jobId).toBe(manual.jobId);
	expect(q.claim(deviceId, false, candidate.jobId)).toBeNull();
	time.value += 100;
	expect(q.claim(deviceId)?.jobId).toBe(manual.jobId);
	q.cancel(owner, manual.jobId);
	expect(q.claim(deviceId, false, manual.jobId)).toBeNull();
	expect(q.job(owner, candidate.jobId).state).toBe("awaiting_approval");
	const ref = q.claim(deviceId, false, candidate.jobId)!;
	expect(ref.jobId).toBe(candidate.jobId);
	q.acknowledge(deviceId, ref);
	expect(q.heartbeat(deviceId, ["codex"], ref, true).cancelled).toBe(true);
	expect(q.authenticate(device.token).autoWrite).toBeUndefined();
	expect(() => q.start(deviceId, ref)).toThrow();
});

it("宿主只能授权当前设备的待批写入，不能代批只读作业", () => {
	const { q, task, deviceId, turn } = fixture({ ...scope, autoWrite: true });
	const read = q.enqueue({ ...task, approvalRequired: true });
	expect(q.claim(deviceId, false, read.jobId)).toBeNull();
	expect(q.job(owner, read.jobId).state).toBe("awaiting_approval");
	const other = q.pair(q.invite(owner, { ...scope, name: "second", autoWrite: true }).code);
	q.heartbeat(other.deviceId, ["codex"]);
	const next = { round: "next", turnEventId: "next" };
	q.remember({ ...turn, ...next });
	const write = q.enqueue({ ...task, ...next, requestEventId: "req2", callId: "call2", write: true });
	expect(q.claim(other.deviceId, false, write.jobId)).toBeNull();
	expect(q.job(owner, write.jobId).state).toBe("awaiting_approval");
});

it.each(["claimed", "acked"])("自动批准只对当次租约有效，%s 超时须重审，开工后超时只对账", (phase) => {
	const { q, connect, task, time, deviceId } = fixture({ ...scope, autoWrite: true });
	const { jobId } = q.enqueue({ ...task, write: true });
	const first = q.claim(deviceId, false, jobId)!;
	if (phase === "acked") q.acknowledge(deviceId, first);
	q.close();
	time.value += 100;
	const peer = connect();
	expect(peer.claim(deviceId)).toBeNull();
	expect(peer.job(owner, jobId).state).toBe("awaiting_approval");
	const second = peer.claim(deviceId, false, jobId)!;
	expect(second.lease).not.toBe(first.lease);
	peer.acknowledge(deviceId, second);
	expect(() => peer.start(deviceId, first)).toThrow();
	peer.start(deviceId, second);
	time.value += 100;
	expect(peer.claim(deviceId, false, jobId)).toBeNull();
	expect(peer.job(owner, jobId).state).toBe("unknown");
	expect(peer.result(deviceId, second, resultDigest).state).toBe("result");
});

it.each(["claimed", "acked"])("开工前 %s 超时可重新领取，旧租约不能再启动或回报", (phase) => {
	const { q, connect, task, time, deviceId } = fixture();
	q.enqueue(task);
	const first = q.claim(deviceId)!;
	if (phase === "acked") q.acknowledge(deviceId, first);
	q.close();
	time.value += 100;
	const peer = connect();
	const second = peer.claim(deviceId)!;
	expect(second.jobId).toBe(first.jobId);
	expect(second.lease).not.toBe(first.lease);
	peer.acknowledge(deviceId, second);
	expect(() => peer.start(deviceId, first)).toThrow();
	peer.start(deviceId, second);
	expect(() => peer.result(deviceId, first, resultDigest)).toThrow();
	expect(peer.result(deviceId, second, resultDigest).state).toBe("result");
});

it("续租只认原 lease。开工后崩溃进入 unknown 且不重派，原回执可恢复", () => {
	const { q, deviceId, running, time, connect } = fixture();
	const { job, ref } = running();
	time.value += 80;
	expect(() => q.heartbeat(deviceId, ["codex"], { ...ref, lease: "x".repeat(43) })).toThrow();
	expect(q.job(owner, job.jobId).leaseUntil).toBe(time.value + 20);
	expect(q.heartbeat(deviceId, ["codex"], ref)).toEqual({ cancelled: false });
	time.value += 25;
	expect(q.job(owner, job.jobId).state).toBe("running");
	q.close();
	const peer = connect();
	time.value += 75;
	peer.sweep();
	expect(peer.job(owner, job.jobId).state).toBe("unknown");
	expect(peer.claim(deviceId)).toBeNull();
	expect(() => peer.heartbeat(deviceId, ["codex"], { ...ref, lease: "x".repeat(43) })).toThrow();
	expect(peer.heartbeat(deviceId, ["codex"], ref)).toEqual({ cancelled: false });
	expect(peer.job(owner, job.jobId).state).toBe("unknown");
	expect(peer.job(owner, job.jobId).leaseUntil).toBeUndefined();
	expect(peer.claim(deviceId)).toBeNull();
	expect(() => peer.acknowledge(deviceId, ref)).toThrow();
	expect(() => peer.start(deviceId, ref)).toThrow();
	expect(peer.result(deviceId, ref, resultDigest).state).toBe("result");
});

it.each(["cancelled", "expired", "revoked"])("开工后短暂离线不会误取消，随后 %s 仍可阻止继续", (state) => {
	const { q, deviceId, running, time, task } = fixture();
	const { job, ref } = running();
	time.value += 110;
	expect(q.heartbeat(deviceId, [], ref).cancelled).toBe(false);
	if (state === "cancelled") q.cancel(owner, job.jobId);
	if (state === "expired") time.value = task.expiresAt;
	if (state === "revoked") {
		q.revoke(owner, deviceId);
		expect(() => q.heartbeat(deviceId, [], ref)).toThrowError(expect.objectContaining({ code: "unauthorized" }));
	} else {
		expect(q.heartbeat(deviceId, [], ref).cancelled).toBe(true);
	}
	expect(q.result(deviceId, ref, resultDigest).state).toBe(state);
	expect(q.posting(job.jobId, resultDigest)).toBe(false);
});

const endings = ["cancelled", "revoked", "expired", "deadline"].flatMap((outcome) =>
	[false, true].map((start) => ({ outcome, start })),
);
it.each(endings)("$outcome 阻断许可，只有已开工的原租约可交迟到摘要，开工=$start", ({ outcome, start }) => {
	const { q, deviceId, task, time } = fixture();
	const job = q.enqueue(task);
	const ref = q.claim(deviceId)!;
	q.acknowledge(deviceId, ref);
	if (start) q.start(deviceId, ref);
	if (outcome === "cancelled") q.cancel(owner, job.jobId);
	if (outcome === "revoked") q.revoke(owner, deviceId);
	if (outcome === "expired") q.expire(job.jobId);
	if (outcome === "deadline") time.value = task.expiresAt;
	const final = outcome === "deadline" ? "expired" : outcome;
	expect(q.job(owner, job.jobId).state).toBe(final);
	expect(() => q.start(deviceId, ref)).toThrow();
	if (!start) expect(() => q.result(deviceId, ref, resultDigest)).toThrow();
	else {
		const late = q.result(deviceId, ref, resultDigest);
		expect(late).toMatchObject({ state: final, resultDigest });
		expect(q.result(deviceId, ref, resultDigest).receipt).toBe(late.receipt);
		expect(() => q.result(deviceId, ref, digest("different"))).toThrow();
	}
	expect(q.posting(job.jobId, resultDigest)).toBe(false);
	expect(() => q.delivered(job.jobId, "output")).toThrow();
});

it("回执稳定；MA 写入先持久化 posting，丢失网络响应或重启后只核对同一事件", () => {
	const { q, running, deviceId, connect, time, task } = fixture();
	const { ref, job } = running();
	const result = q.result(deviceId, ref, resultDigest);
	expect(result.receipt).toBeTruthy();
	expect(q.posting(job.jobId, digest("wrong"))).toBe(false);
	expect(q.posting(job.jobId, resultDigest)).toBe(true);
	q.close();
	time.value = task.expiresAt;
	const peer = connect();
	expect(peer.turns().map((t) => t.round)).toEqual([task.round]);
	expect(peer.claim(deviceId)).toBeNull();
	expect(peer.job(owner, job.jobId).state).toBe("posting");
	expect(peer.result(deviceId, ref, resultDigest).receipt).toBe(result.receipt);
	expect(peer.posting(job.jobId, resultDigest)).toBe(false);
	peer.delivered(job.jobId, "output");
	peer.delivered(job.jobId, "output");
	expect(() => peer.delivered(job.jobId, "different")).toThrow();
	expect(peer.posting(job.jobId, resultDigest)).toBe(false);
	expect(peer.job(owner, job.jobId)).toMatchObject({ state: "delivered", outputEventId: "output" });
});

// 两个独立 Node 进程同时过闸，覆盖同机多实例。各自只发回是否取得许可，不打印令牌。
function contender() {
	const child = spawn(
		process.execPath,
		[
			"--import",
			"tsx",
			"--input-type=module",
			"-e",
			`
		import {createInterface} from "node:readline";
		import {DeviceQueue} from "./src/queue.ts";
		const input=createInterface({input:process.stdin})[Symbol.asyncIterator]();
		console.log("ready");
		const {file,time,deviceId,jobId,digest}=JSON.parse((await input.next()).value);
		const q=new DeviceQueue(file,{now:()=>time,leaseMs:100});
		try {
			console.log((jobId?q.posting(jobId,digest):Boolean(q.claim(deviceId)))?"won":"lost");
		} finally {q.close()}
	`,
		],
		{ cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: ["pipe", "pipe", "inherit"] },
	);
	const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	onTestFinished(() => {
		if (child.exitCode === null) child.kill();
	});
	return {
		ready: output.next(),
		async compete(body: object) {
			child.stdin.end(`${JSON.stringify(body)}\n`);
			return (await output.next()).value;
		},
	};
}

it("两进程争抢同一设备只有一个领取者，争抢同一个 MA 回填也只有一方取得许可", async () => {
	const { file, deviceId, q, time, task } = fixture();
	const job = q.enqueue(task);
	async function race(posting: boolean) {
		const parties = [contender(), contender()];
		expect((await Promise.all(parties.map((c) => c.ready))).map((r) => r.value)).toEqual(["ready", "ready"]);
		const request = { file, deviceId, time: time.value, ...(posting && { jobId: job.jobId, digest: resultDigest }) };
		const results = await Promise.all(parties.map((c) => c.compete(request)));
		expect(results.sort()).toEqual(["lost", "won"]);
	}
	await race(false);
	time.value += 101;
	const next = q.claim(deviceId)!;
	expect(next.jobId).toBe(job.jobId);
	q.acknowledge(deviceId, next);
	q.start(deviceId, next);
	q.result(deviceId, next, resultDigest);
	await race(true);
	expect(q.job(owner, job.jobId).state).toBe("posting");
}, 15_000);

it("磁盘不留明文令牌、Provider 事件、任务、结果或本机路径", () => {
	const { q, file, task, device, turn, invite } = fixture();
	const extended = {
		...task,
		objective: "private command -- never stored",
		path: "/private/data",
		metadata: { apiKey: "not-a-real-secret" },
	};
	const job = q.enqueue(extended);
	const ref = q.claim(device.deviceId)!;
	q.acknowledge(device.deviceId, ref);
	q.start(device.deviceId, ref);
	q.result(device.deviceId, ref, resultDigest);
	q.close();
	const bytes = readFileSync(file);
	for (const text of [
		device.token,
		invite.code,
		ref.lease,
		extended.objective,
		extended.path,
		extended.metadata.apiKey,
		"private result -- never stored",
	])
		expect(bytes.includes(text)).toBe(false);
	expect(bytes.includes(extended.requestDigest)).toBe(true);
	expect(bytes.includes(resultDigest)).toBe(true);
	const store = new DeviceQueue(file);
	expect(store.jobs(owner, turn.sessionId)[0]?.jobId).toBe(job.jobId);
	store.close();
	if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
});

it("同名重配不继承旧任务或租约，撤权前已开工作业只能凭原租约对账", () => {
	const { q, device, deviceId, turn, task, running } = fixture();
	const { job, ref } = running();
	q.revoke(owner, deviceId);
	const replacement = q.pair(q.invite(owner, scope).code);
	q.heartbeat(replacement.deviceId, ["codex"]);
	expect(replacement.deviceId).not.toBe(deviceId);
	expect(q.claim(replacement.deviceId)).toBeNull();
	expect(() => q.heartbeat(deviceId, ["codex"], ref)).toThrow();
	expect(() => q.result(replacement.deviceId, ref, resultDigest)).toThrow();
	expect(q.authenticate(device.token, true).deviceId).toBe(deviceId);
	const late = q.result(deviceId, ref, resultDigest);
	expect(late.state).toBe("revoked");
	expect(late.receipt).toBeTruthy();
	expect(q.posting(job.jobId, resultDigest)).toBe(false);
	const next = {
		...turn,
		round: "replacement",
		turnEventId: "second",
		targets: [{ ...turn.targets[0]!, deviceId: replacement.deviceId }],
	};
	q.remember(next);
	const fresh = q.enqueue({
		...task,
		round: next.round,
		turnEventId: next.turnEventId,
		requestEventId: "second-req",
		callId: "second-call",
		deviceId: replacement.deviceId,
	});
	expect(q.claim(replacement.deviceId)?.jobId).toBe(fresh.jobId);
	expect(q.jobForTurn(owner, turn)?.receipt).toBe(late.receipt);
	expect(q.jobForTurn(owner, next)?.state).toBe("claimed");
	expect(q.jobForTurn("other", turn)).toBeUndefined();
	expect(q.jobForTurn(owner, { ...turn, sessionId: "other" })).toBeUndefined();
	expect(q.jobForTurn(owner, { ...turn, turnEventId: next.turnEventId })).toBeUndefined();
});

it("等待中的设备只在批准后醒来，未提交的操作和重复心跳不发出可领通知", async () => {
	const { q, deviceId, task } = fixture();
	const stop = new AbortController();
	let notified = false;
	const waiting = q.waitForWork(deviceId, 5000, stop.signal).then(() => {
		notified = true;
	});
	try {
		const job = q.enqueue({ ...task, write: true });
		q.heartbeat(deviceId, ["codex"]);
		expect(() => q.approve("other", job.jobId)).toThrow();
		await Promise.resolve();
		expect(notified).toBe(false);
		q.approve(owner, job.jobId);
		await Promise.resolve();
		expect(notified).toBe(true);
		expect(q.claim(deviceId)?.jobId).toBe(job.jobId);
	} finally {
		stop.abort();
		await waiting;
	}
});

it("只撤回未开工需与许可原子互斥，不能误停抢先完成 start 的设备", () => {
	const { q, running, turn, connect } = fixture();
	const { job } = running();
	expect(() => connect().cancelTurn(owner, turn, true)).toThrow();
	expect(q.job(owner, job.jobId).state).toBe("running");
	expect(q.cancelTurn(owner, turn)).toBe(true);
});
