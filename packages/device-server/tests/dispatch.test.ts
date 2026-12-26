import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { expect, onTestFinished, test, vi } from "vitest";
import { type DeviceDispatchHost, type DeviceRequest, openDeviceServer } from "../src/index.js";

const input = { sessionId: "session", text: "检查本轮任务", clientMessageId: "m1" };
const owner = "member";

function fixture() {
	const directory = mkdtempSync(join(tmpdir(), "device-host-"));
	let server = openDeviceServer({ directory });
	onTestFinished(async () => {
		await server.close();
		rmSync(directory, { recursive: true, force: true });
	});
	let request: DeviceRequest | undefined;
	const host: DeviceDispatchHost = {
		async authorize() {},
		async requireActive() {},
		async readyToSend() {},
		async send(_owner, _session, prompt, _key, beforeSend) {
			beforeSend();
			const { round, targets } = JSON.parse(prompt);
			request = {
				requestEventId: "request",
				callId: "call",
				task: { round, target: targets[0].target, objective: "检查测试文件" },
			};
			return "user";
		},
		async recoverSubmission() {
			return undefined;
		},
		async discover() {
			return request;
		},
		async verify() {
			return request;
		},
		async interrupt() {},
		encode(_job, result) {
			return { output: result.text, is_error: false };
		},
		async submitResult(_job, _output, validate, reserve) {
			await validate();
			expect(reserve()).toBe(true);
			expect(reserve()).toBe(false);
		},
		async receipt() {
			return undefined;
		},
	};
	const service = server.start(host);
	const { token } = service.pair(
		service.invite(owner, {
			project: "sample",
			name: "device",
			defaultAgent: "reader",
			agents: ["reader"],
			write: false,
		}),
	);
	const queue = server.queue;
	const claimed = async () => {
		await service.heartbeat(token, { ready: ["reader"] });
		await service.submit(owner, input);
		await tick();
		const task = await service.claim(token, {});
		expect(task).toBeTruthy();
		const ref = { jobId: task!.jobId, lease: task!.lease };
		await service.ack(token, ref);
		return ref;
	};
	return {
		service,
		server,
		host,
		queue,
		token,
		claimed,
		async restart() {
			await server.close();
			server = openDeviceServer({ directory });
			return server.start(host);
		},
	};
}

test("同一实例不能启动两次，发出前可释放，回包丢失后仅按原回执恢复", async () => {
	const { service, server, host, queue } = fixture();
	expect(() => server.start(host)).toThrow("已启动");
	const rejected = vi.fn();
	const send = vi
		.spyOn(host, "send")
		.mockRejectedValueOnce(new Error("额度不足"))
		.mockImplementationOnce(async (_o, _s, _p, _id, begin) => {
			begin();
			throw new Error("未知");
		});
	await expect(service.submit(owner, input, rejected)).rejects.toThrow("额度不足");
	expect(queue.pending()).toHaveLength(0);
	await expect(service.submit(owner, input, rejected)).rejects.toThrow("未知");
	expect(queue.pending()).toHaveLength(1);
	await expect(service.submit(owner, input, rejected)).rejects.toMatchObject({ code: "request_pending" });
	vi.spyOn(host, "recoverSubmission").mockResolvedValue("original");
	expect(await service.submit(owner, input)).toMatchObject({ turnEventId: "original" });
	expect(queue.pending()).toHaveLength(0);
	expect(rejected).toHaveBeenCalledTimes(1);
	expect(send).toHaveBeenCalledTimes(2);
	await server.close();
	expect(() => server.start(host)).toThrow("关闭");
});

test("ACK 后原待办暂缺时不开工，内容改变后旧许可作废", async () => {
	const { service, host, queue, token, claimed } = fixture();
	const ref = await claimed();
	const original = host.verify.bind(host);
	vi.spyOn(host, "verify")
		.mockResolvedValueOnce(undefined)
		.mockImplementationOnce(async (job) => {
			const req = (await original(job)) as DeviceRequest;
			return { ...req, task: { ...req.task, objective: "另一任务" } };
		});
	await expect(service.start(token, ref)).rejects.toMatchObject({ code: "conflict" });
	expect(queue.job(owner, ref.jobId).state).toBe("acked");
	await expect(service.start(token, ref)).rejects.toMatchObject({ code: "conflict" });
	expect(queue.job(owner, ref.jobId).state).toBe("expired");
});

test("结果提交后回执丢失，重启只核对历史，一次提交且不重新执行", async () => {
	const { service, host, token, claimed, restart } = fixture();
	const ref = await claimed();
	await service.start(token, ref);
	const original = host.submitResult.bind(host);
	const post = vi.spyOn(host, "submitResult").mockImplementation(async (...args) => {
		await original(...args);
		throw new Error("回执丢失");
	});
	const result = { ...ref, text: "ok", status: "done" as const };
	await expect(service.result(token, result)).rejects.toThrow("回执丢失");
	const resumed = await restart();
	expect(await resumed.claim(token, {})).toBeNull();
	vi.spyOn(host, "receipt").mockResolvedValue("unique");
	const saved = await resumed.result(token, result);
	expect(saved).toMatchObject({ state: "delivered", settled: true });
	expect(await resumed.result(token, result)).toEqual(saved);
	expect(post).toHaveBeenCalledTimes(1);
});

test("15 秒空闲长轮询仅做低频补查，拒绝同设备并发并能在关停时立即返回", async () => {
	vi.useFakeTimers();
	try {
		const { service, server, queue, token } = fixture();
		await service.heartbeat(token, { ready: ["reader"] });
		const calls = vi.spyOn(queue, "claim");
		const poll = service.claim(token, { waitMs: 15000 });
		await expect(service.claim(token, {})).rejects.toMatchObject({ code: "conflict" });
		await vi.advanceTimersByTimeAsync(4999);
		expect(calls).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(10001);
		expect(await poll).toBeNull();
		expect(calls).toHaveBeenCalledTimes(4);
		const parked = service.claim(token, { waitMs: 15000 });
		await vi.advanceTimersByTimeAsync(0);
		await server.close();
		expect(await parked).toBeNull();
		expect(calls).toHaveBeenCalledTimes(5);
	} finally {
		vi.useRealTimers();
	}
});

test("入队和能力恢复只唤醒目标设备，按轮查询不扫描会话任务列表", async () => {
	const { service, server, queue, token } = fixture();
	const second = service.pair(
		service.invite(owner, {
			name: "second",
			agents: ["reader"],
			defaultAgent: "reader",
			project: "sample",
			write: false,
		}),
	);
	const first = queue.authenticate(token);
	await service.heartbeat(token, { ready: [] });
	await service.heartbeat(second.token, { ready: ["reader"] });
	const claims = vi.spyOn(queue, "claim");
	const jobs = vi.spyOn(queue, "jobs");
	const waiting = service.claim(token, { waitMs: 15000 });
	const other = service.claim(second.token, { waitMs: 15000 });
	await tick();
	const sent = await service.submit(owner, { ...input, deviceId: first.deviceId });
	await tick();
	const turn = { sessionId: input.sessionId, ...sent };
	expect((await service.jobForTurn(owner, turn))?.state).toBe("queued");
	expect(jobs).not.toHaveBeenCalled();
	expect(claims.mock.calls.filter(([id]) => id === first.deviceId)).toHaveLength(2);
	await service.heartbeat(token, { ready: ["reader"] });
	const actual = await waiting;
	expect(actual?.deviceId).toBe(first.deviceId);
	expect(claims.mock.calls.filter(([id]) => id === second.deviceId)).toHaveLength(1);
	await server.close();
	expect(await other).toBeNull();
});

test("原租约到期唤醒新轮询，旧 ACK 无权开工，撤权及时结束仍在等待的领取", async () => {
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
	try {
		const { service, queue, token, claimed } = fixture();
		const old = await claimed();
		const leaseUntil = queue.job(owner, old.jobId).leaseUntil!;
		await vi.advanceTimersByTimeAsync(leaseUntil - Date.now() - 100);
		const calls = vi.spyOn(queue, "claim");
		const waiting = service.claim(token, { waitMs: 15000 });
		await vi.advanceTimersByTimeAsync(99);
		expect(calls).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(1);
		const next = await waiting;
		expect(next?.jobId).toBe(old.jobId);
		expect(next?.lease).not.toBe(old.lease);
		await service.ack(token, { jobId: next!.jobId, lease: next!.lease });
		await expect(service.start(token, old)).rejects.toMatchObject({ code: "conflict" });
		expect(queue.job(owner, old.jobId).startedAt).toBeUndefined();
		const parked = service.claim(token, { waitMs: 15000 });
		await vi.advanceTimersByTimeAsync(0);
		service.revoke(owner, next!.deviceId);
		await expect(parked).rejects.toMatchObject({ code: "unauthorized" });
	} finally {
		vi.useRealTimers();
	}
});

test("空轮询断开立即释放，重连不等旧轮询或吞掉下一笔作业", async () => {
	const { service, token, queue } = fixture();
	await service.heartbeat(token, { ready: ["reader"] });
	const abort = new AbortController();
	const waiting = service.claim(token, { waitMs: 15000 }, abort.signal);
	await tick();
	abort.abort();
	expect(await waiting).toBeNull();
	await service.submit(owner, input);
	await tick();
	const job = await service.claim(token, {});
	expect(job?.jobId).toBe(queue.jobs(owner)[0]?.jobId);
});
