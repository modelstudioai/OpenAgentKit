/**
 * 第三阶段的目标合同，未接入线上平台。真实 SQLite DeviceQueue 负责租约、许可、作业和回执，
 * 真实 SDK 负责解析及编码 SessionEvent。只有现行接口尚缺的字段与查询索引放在测试夹具内。
 */
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { DeviceJob, DeviceResult, DeviceTurn } from "@openagentkit/device-server";
import { DeviceQueue } from "@openagentkit/device-server";
import { localAgentToolResult, pendingLocalAgentRequest, type SessionEvent } from "@openagentkit/sdk/protocol";
import { describe, expect, it, onTestFinished } from "vitest";

const digest = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const owner = "subject-alice";
const scope = {
	name: "book",
	project: "demo",
	agents: ["codex" as const],
	defaultAgent: "codex" as const,
	write: false,
};
const result: DeviceResult = { status: "done", text: "已核对合成文件" };
const thread = "thrd_fixture";
const call = "call_fixture";

function events(turn: DeviceTurn, threadId = thread): SessionEvent[] {
	const metadata = { thread_id: threadId, event_status: "completed" as const };
	return [
		{
			event_id: turn.turnEventId,
			type: "message",
			role: "user",
			metadata,
			content: [{ type: "text", text: "请核对项目文件" }],
		},
		{
			event_id: "evt_request",
			type: "function_call",
			role: "assistant",
			metadata,
			content: [
				{
					type: "data",
					data: {
						name: "run_local_agent",
						call_id: call,
						arguments: JSON.stringify({
							round: turn.round,
							target: "target",
							objective: "读取合成文件",
							path: "demo.txt",
						}),
					},
				},
			],
		},
	];
}

type Grant = {
	environment_id: string;
	worker_id: string;
	credential_id: string;
	credential_epoch: number;
	capabilities_revision: number;
};
type Attempt = Grant & {
	job_id: string;
	attempt: number;
	lease_id: string;
	lease_expires_at: number;
	deadline_at: number;
};
function origin(job: DeviceJob) {
	return {
		session_id: job.sessionId,
		session_thread_id: job.threadId,
		turn_event_id: job.turnEventId,
		request_event_id: job.requestEventId,
		call_id: job.callId,
	};
}

function fixture(deadlineMs = 120000, pendingMs = 90000) {
	let now = 1_000_000;
	const queue = new DeviceQueue(":memory:", { now: () => now, leaseMs: 1000 });
	onTestFinished(() => queue.close());
	const worker = queue.pair(queue.invite(owner, scope).code);
	const grant: Grant = {
		environment_id: "env_1",
		worker_id: worker.deviceId,
		credential_id: "cred_1",
		credential_epoch: 1,
		capabilities_revision: 1,
	};
	const current = { ...grant };
	const deadline_at = now + deadlineMs,
		pending_expires_at = now + pendingMs;
	const turn: DeviceTurn = {
		owner,
		sessionId: "session-original",
		turnEventId: "evt_user",
		round: "round_1",
		targets: [{ target: "target", deviceId: worker.deviceId, project: scope.project, agent: "codex", writable: false }],
		expiresAt: Math.min(deadline_at, pending_expires_at),
	};
	const history = events(turn);
	const request = pendingLocalAgentRequest(turn, history, [call])!;
	const task = {
		owner,
		sessionId: turn.sessionId,
		turnEventId: turn.turnEventId,
		round: turn.round,
		requestEventId: request.requestEventId,
		callId: request.callId,
		threadId: request.threadId,
		requestDigest: digest(request),
		target: request.task.target,
		deviceId: worker.deviceId,
		project: scope.project,
		agent: "codex" as const,
		expiresAt: turn.expiresAt,
		write: false,
		approvalRequired: false,
	};
	queue.remember(turn);

	function authorize(claim: Grant) {
		const device = queue.authenticate(worker.token);
		if (
			claim.worker_id !== device.deviceId ||
			claim.environment_id !== current.environment_id ||
			claim.credential_id !== current.credential_id ||
			claim.credential_epoch !== current.credential_epoch
		)
			throw Error("stale_credential");
		// 新能力声明不能为按旧版本生成的任务补授权。
		if (
			claim.capabilities_revision !== current.capabilities_revision ||
			current.capabilities_revision !== grant.capabilities_revision
		)
			throw Error("stale_capabilities");
	}
	let issued: Attempt | undefined;
	function poll(claim = grant) {
		authorize(claim);
		const lease = queue.claim(claim.worker_id);
		if (!lease) return;
		const job = queue.job(owner, lease.jobId);
		issued = {
			...claim,
			job_id: lease.jobId,
			attempt: (issued?.attempt ?? 0) + 1,
			lease_id: lease.lease,
			lease_expires_at: job.leaseUntil!,
			deadline_at,
		};
		return { ...issued };
	}
	function ref(a: Attempt) {
		if (!isDeepStrictEqual(issued, a)) throw Error("wrong_attempt");
		return { jobId: a.job_id, lease: a.lease_id };
	}
	function ack(a: Attempt) {
		authorize(a);
		queue.acknowledge(a.worker_id, ref(a));
	}
	function heartbeat(a: Attempt) {
		authorize(a);
		const { cancelled } = queue.heartbeat(a.worker_id, ["codex"], ref(a));
		return { cancel_requested: cancelled, lease_expires_at: queue.job(owner, a.job_id).leaseUntil };
	}
	const records = new Map<string, { job_id: string; start_receipt_id?: string; result_id?: string }>();
	function start(a: Attempt, request_id = "start") {
		authorize(a);
		const original = queue.job(owner, a.job_id);
		const pending = pendingLocalAgentRequest(turn, history, [original.callId]);
		if (!pending || digest(pending) !== original.requestDigest) throw Error("pending_changed");
		queue.start(a.worker_id, ref(a));
		const job = queue.job(owner, a.job_id);
		const start_receipt_id = digest([job.jobId, job.startedAt, a.attempt, request_id]);
		records.set(request_id, { job_id: job.jobId, start_receipt_id });
		return start_receipt_id;
	}
	function inspect(job_id: string, request_id: string) {
		const job = queue.job(owner, job_id);
		const receipt = records.get(request_id);
		if (!receipt || receipt.job_id !== job_id) return;
		return receipt.result_id
			? { ...receipt, result_digest: job.resultDigest, receipt: job.receipt, output_event_id: job.outputEventId }
			: { ...receipt };
	}
	function submit(
		a: Attempt,
		request_id: string,
		result_id: string,
		payload = result,
		start_receipt_id = records.get("start")?.start_receipt_id,
	) {
		// 只允许原设备核对已开工后的旧回执。撤权后的证据不允许 MA 续跑。
		const workerId = queue.authenticate(worker.token, true).deviceId;
		if (
			!start_receipt_id ||
			![...records.values()].some((r) => r.job_id === a.job_id && r.start_receipt_id === start_receipt_id)
		)
			throw Error("start_receipt_conflict");
		const previous = records.get(request_id);
		if (
			(previous && previous.result_id !== result_id) ||
			[...records.values()].some((r) => r.job_id === a.job_id && r.result_id && r.result_id !== result_id)
		)
			throw Error("result_id_conflict");
		const envelope = localAgentToolResult(request, payload);
		const job = queue.result(workerId, ref(a), digest(envelope.content[0]!.data.output));
		records.set(request_id, { job_id: a.job_id, result_id });
		return { job, envelope };
	}
	function running() {
		queue.heartbeat(worker.deviceId, ["codex"]);
		queue.enqueue(task);
		const a = poll()!;
		ack(a);
		start(a);
		return a;
	}
	return {
		queue,
		worker,
		grant,
		current,
		turn,
		task,
		request,
		history,
		advance: (ms: number) => {
			now += ms;
		},
		poll,
		ack,
		heartbeat,
		start,
		inspect,
		submit,
		running,
	};
}

describe("拟议平台合同（离线），现有 SDK 与设备队列的边界", () => {
	it("旧代次凭据与其他环境不能领取、确认或开工，撤权后原令牌失效", () => {
		const f = fixture();
		f.queue.heartbeat(f.worker.deviceId, ["codex"]);
		const job = f.queue.enqueue(f.task);
		for (const claim of [
			{ ...f.grant, credential_epoch: 0 },
			{ ...f.grant, environment_id: "other" },
			{ ...f.grant, credential_id: "other" },
		])
			expect(() => f.poll(claim)).toThrow("stale_credential");
		expect(f.queue.job(owner, job.jobId).state).toBe("queued");
		const assigned = f.poll()!;
		expect(() => f.ack({ ...assigned, worker_id: randomUUID() })).toThrow("stale_credential");
		f.ack(assigned);
		f.current.credential_epoch++;
		expect(() => f.start(assigned)).toThrow("stale_credential");
		f.queue.revoke(owner, assigned.worker_id);
		expect(() => f.queue.authenticate(f.worker.token)).toThrowError(expect.objectContaining({ code: "unauthorized" }));
		expect(f.queue.job(owner, job.jobId)).toMatchObject({ state: "revoked" });
		expect(f.queue.job(owner, job.jobId).startedAt).toBeUndefined();
	});

	it("开工前重领沿用 job_id，换 attempt 和 lease，拒绝拼接标识", () => {
		const f = fixture();
		f.queue.heartbeat(f.worker.deviceId, ["codex"]);
		f.queue.enqueue(f.task);
		const a = f.poll()!;
		f.ack(a);
		f.advance(1000);
		const b = f.poll()!;
		expect(b.job_id).toBe(a.job_id);
		expect(b.attempt).toBe(a.attempt + 1);
		expect(b.lease_id).not.toBe(a.lease_id);
		expect(b.lease_expires_at).toBeGreaterThan(a.lease_expires_at);
		expect(() => f.queue.acknowledge(a.worker_id, { jobId: a.job_id, lease: a.lease_id })).toThrowError(
			expect.objectContaining({ code: "conflict" }),
		);
		for (const changed of [
			{ ...b, job_id: randomUUID() },
			{ ...b, attempt: a.attempt },
			{ ...b, lease_id: a.lease_id },
		]) {
			expect(() => f.ack(changed)).toThrow("wrong_attempt");
		}
		f.ack(b);
		const proof = f.start(b);
		expect(f.inspect(b.job_id, "start")).toEqual({ job_id: b.job_id, start_receipt_id: proof });
		expect(f.inspect(b.job_id, "unknown")).toBeUndefined();
		expect(() => f.start(b)).toThrowError(expect.objectContaining({ code: "conflict" }));
	});

	it("已开工的租约丢失只进入 unknown，原尝试的迟到结果可以对账", () => {
		const f = fixture(),
			a = f.running();
		f.advance(1001);
		expect(f.queue.job(owner, a.job_id).state).toBe("unknown");
		expect(f.poll()).toBeUndefined();
		expect(() => f.submit({ ...a, attempt: a.attempt + 1 }, "post", "r1")).toThrow("wrong_attempt");
		expect(f.submit(a, "post", "r1").job.state).toBe("result");
	});

	it("心跳只续原租约，只有任务所有者可取消，取消后停止续租和回填", () => {
		const f = fixture(),
			a = f.running();
		f.advance(500);
		expect(() => f.heartbeat({ ...a, attempt: a.attempt + 1 })).toThrow("wrong_attempt");
		expect(f.heartbeat(a)).toEqual({ cancel_requested: false, lease_expires_at: a.lease_expires_at + 500 });
		expect(() => f.queue.cancel("other", a.job_id)).toThrowError(expect.objectContaining({ code: "not_found" }));
		expect(f.queue.cancel(owner, a.job_id).state).toBe("cancelled");
		expect(f.heartbeat(a)).toEqual({ cancel_requested: true, lease_expires_at: undefined });
		const { job } = f.submit(a, "post", "late");
		expect(f.queue.posting(job.jobId, job.resultDigest!)).toBe(false);
	});

	it("确认领取后若原 MA 会话已进入下一轮，不再为旧请求签发许可", () => {
		const f = fixture();
		f.queue.heartbeat(f.worker.deviceId, ["codex"]);
		f.queue.enqueue(f.task);
		const a = f.poll()!;
		f.ack(a);
		f.history.push({ ...f.history[0]!, event_id: "next_user" });
		expect(() => f.start(a)).toThrow("pending_changed");
		expect(f.inspect(a.job_id, "start")).toBeUndefined();
		expect(f.queue.job(owner, a.job_id).startedAt).toBeUndefined();
	});

	it("撤权后迟到的原作业只留结果证据，不允许继续回填", () => {
		const f = fixture(),
			a = f.running();
		f.queue.revoke(owner, a.worker_id);
		const { job } = f.submit(a, "late", "r1");
		expect(job.state).toBe("revoked");
		expect(job.receipt).toBeTruthy();
		expect(f.queue.posting(job.jobId, job.resultDigest!)).toBe(false);
	});

	it.each([
		[2000, 800],
		[800, 2000],
	])("离线等待取 deadline_at(%i) 与 pending_expires_at(%i) 先到者", (deadline, pending) => {
		const f = fixture(deadline, pending);
		const job = f.queue.enqueue(f.task);
		expect(f.poll()).toBeUndefined();
		f.advance(799);
		f.queue.heartbeat(f.worker.deviceId, ["codex"]);
		const a = f.poll()!;
		expect(a.lease_expires_at).toBe(job.expiresAt);
		f.ack(a);
		f.advance(1);
		expect(() => f.start(a)).toThrowError(expect.objectContaining({ code: "conflict" }));
		expect(f.queue.job(owner, job.jobId).state).toBe("expired");
		expect(f.poll()).toBeUndefined();
	});

	it("原 session、turn、request、call 和 thread 都参与请求核对和 SDK 回填", () => {
		const f = fixture(),
			a = f.running();
		for (const changed of [
			{ sessionId: "foreign" },
			{ turnEventId: "older" },
			{ requestEventId: "replaced" },
			{ callId: "second" },
			{ threadId: "thrd_other" },
		]) {
			expect(() => f.queue.enqueue({ ...f.task, ...changed })).toThrowError(
				expect.objectContaining({ code: "conflict" }),
			);
		}
		const wrong = events(f.turn, "thrd_other");
		expect(pendingLocalAgentRequest(f.turn, [f.history[0]!, wrong[1]!], [call])).toBeUndefined();
		const { job, envelope } = f.submit(a, "post", "result-1");
		expect(origin(job)).toEqual({
			session_id: f.turn.sessionId,
			session_thread_id: thread,
			turn_event_id: f.turn.turnEventId,
			request_event_id: f.request.requestEventId,
			call_id: call,
		});
		expect(envelope).toMatchObject({
			type: "function_call_output",
			role: "tool",
			session_thread_id: thread,
			is_error: false,
			content: [{ data: { call_id: call } }],
		});
		const reply: SessionEvent = { ...envelope, event_id: "output", metadata: { thread_id: thread } };
		expect(pendingLocalAgentRequest(f.turn, [...f.history, reply], [call])).toBeUndefined();
	});

	it("同结果 ID 与摘要返回相同回执，查询已有输出，异摘要或异 ID 拒绝", () => {
		const f = fixture(),
			a = f.running();
		expect(() => f.submit(a, "post", "result-1", result, "forged")).toThrow("start_receipt_conflict");
		expect(f.inspect(a.job_id, "post")).toBeUndefined();
		const { job, envelope } = f.submit(a, "post", "result-1");
		const result_digest = digest(envelope.content[0]!.data.output);
		expect(f.inspect(a.job_id, "post")).toMatchObject({ result_id: "result-1", result_digest, receipt: job.receipt });
		expect(f.submit(a, "retry", "result-1").job.receipt).toBe(job.receipt);
		expect(() => f.submit(a, "post", "result-2")).toThrow("result_id_conflict");
		expect(() => f.submit(a, "retry", "result-1", { ...result, text: "篡改内容" })).toThrowError(
			expect.objectContaining({ code: "conflict" }),
		);
		expect(f.queue.posting(job.jobId, result_digest)).toBe(true);
		expect(f.queue.posting(job.jobId, result_digest)).toBe(false);
		f.queue.delivered(job.jobId, "output-1");
		expect(f.inspect(job.jobId, "post")).toMatchObject({ output_event_id: "output-1", receipt: job.receipt });
		expect(() => f.queue.delivered(job.jobId, "output-2")).toThrowError(expect.objectContaining({ code: "conflict" }));
	});

	it("动态能力撤下并恢复后，旧版本不能用新能力补授权", () => {
		const f = fixture();
		f.queue.heartbeat(f.worker.deviceId, ["codex"]);
		f.queue.enqueue(f.task);
		const a = f.poll()!;
		f.ack(a);
		f.queue.heartbeat(a.worker_id, []);
		expect(() => f.queue.start(a.worker_id, { jobId: a.job_id, lease: a.lease_id })).toThrowError(
			expect.objectContaining({ code: "conflict" }),
		);
		f.current.capabilities_revision++;
		f.queue.heartbeat(a.worker_id, ["codex"]);
		expect(() => f.start(a)).toThrow("stale_capabilities");
		expect(() => f.start({ ...a, capabilities_revision: f.current.capabilities_revision })).toThrow(
			"stale_capabilities",
		);
		expect(f.queue.job(owner, a.job_id).startedAt).toBeUndefined();
	});

	it("群共享只共享上下文，个人设备需要可信回调及原组织发送者的独立绑定", () => {
		const f = fixture();
		const verified = {
			channel: "im",
			corp_id: "corp",
			bot_id: "bot",
			conversation_id: "room",
			sender_id: "alice",
			message_id: "m1",
			session_mode: "per_user",
		};
		const bindings = new Map([[JSON.stringify(["im", "corp", "bot", "alice"]), owner]]);
		const lookup = (event: typeof verified, proof: typeof verified | undefined) => {
			if (!isDeepStrictEqual(event, proof) || event.session_mode !== "per_user") return [];
			const subject = bindings.get(JSON.stringify([event.channel, event.corp_id, event.bot_id, event.sender_id]));
			return subject ? f.queue.devices(subject).filter((d) => !d.revoked) : [];
		};
		const shared = { ...verified, session_mode: "shared" };
		expect(lookup(shared, shared)).toEqual([]);
		expect(lookup(verified, undefined)).toEqual([]);
		expect(lookup({ ...verified, sender_id: "mallory" }, verified)).toEqual([]);
		for (const change of [{ corp_id: "other" }, { sender_id: "someone" }, { bot_id: "other" }]) {
			const event = { ...verified, ...change };
			expect(lookup(event, event)).toEqual([]);
		}
		expect(lookup(verified, verified).map((d) => d.deviceId)).toEqual([f.worker.deviceId]);
		expect(() => f.queue.enqueue({ ...f.task, owner: "room" })).toThrow();
		expect(f.queue.jobs(owner)).toEqual([]);
	});
});
