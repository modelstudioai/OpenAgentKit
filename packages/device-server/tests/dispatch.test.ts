import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { expect, expectTypeOf, onTestFinished, test, vi } from "vitest";
import { type DeviceDispatchHost, type DeviceRequest, type DeviceStore, openDeviceServer } from "../src/index.js";

const input = { sessionId: "session", text: "检查本轮任务", clientMessageId: "m1" };
const owner = "member";

test("旧存储可继续使用原配对，仅在请求改名时报告不支持", async () => {
	expectTypeOf<Omit<DeviceStore, "rename">>().toExtend<DeviceStore>();
	const { service, queue, token } = fixture();
	Object.defineProperty(queue, "rename", { value: undefined });
	const before = queue.authenticate(token);
	expect(() => service.rename(owner, before.deviceId, before.name, "新名称")).toThrowError(
		expect.objectContaining({
			name: "DeviceError",
			code: "not_found",
			message: "当前设备存储不支持改名",
			retryable: false,
		}),
	);
	expect(queue.authenticate(token)).toEqual(before);
	await expect(service.heartbeat(token, { ready: ["reader"] })).resolves.toMatchObject({ cancelled: false });
});

test("首次就绪前不受理新直连任务，暂停后只返回已受理任务的原回执", async () => {
	const { service, token } = fixture();
	const { deviceId } = service.devices(owner)[0]!;
	const submit = service.bindDirect(owner, "test", {
		active: () => true,
		read: (chain) => ({ chain, deviceId, agent: "reader", project: "sample", objective: "核对", write: false }),
		result: () => undefined,
		save: () => {
			throw Error("不应开工");
		},
	});
	await expect(submit("early")).rejects.toMatchObject({ code: "conflict" });
	expect(await submit("early", true)).toBeUndefined();
	await service.heartbeat(token, { ready: ["reader"] });
	expect(await service.claim(token, { waitMs: 0 })).toBeNull();
	const ref = await submit("ready");
	expect(ref).toBeDefined();
	await service.heartbeat(token, { ready: [] });
	expect(await submit("ready")).toEqual(ref);
	await expect(submit("paused")).rejects.toMatchObject({ code: "conflict" });
	expect(await service.jobs(owner)).toHaveLength(1);
});

test("成员检查期间取消直派，不会出现迟到的开工许可", async () => {
	const { service, host } = fixture();
	const device = service.devices(owner)[0]!;
	let active = true;
	const submit = service.bindDirect(owner, "test", {
		active: () => active,
		read: () => ({
			chain: "chain",
			deviceId: device.deviceId,
			agent: "reader",
			project: "sample",
			objective: "核对",
			write: false,
		}),
		result: () => undefined,
		save: () => {
			throw Error("不应开工");
		},
	});
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	vi.spyOn(host, "requireActive").mockImplementationOnce(() => gate);
	const late = submit("late");
	active = false;
	expect(await submit("late", true)).toBeUndefined();
	release();
	await expect(late).rejects.toMatchObject({ code: "conflict" });
	expect(await service.jobs(owner)).toEqual([]);
});

test("受信应用直派只使用原队列，重启、重复提交和续接均不触达 MA", async () => {
	const h = fixture();
	let service = h.service;
	for (const method of [
		"authorize",
		"send",
		"readyToSend",
		"discover",
		"verify",
		"encode",
		"submitResult",
		"receipt",
		"interrupt",
	] as const)
		vi.spyOn(h.host, method).mockImplementation(() => {
			throw new Error("unexpected provider call");
		});
	const device = service.devices(owner)[0]!;
	const task = {
		chain: "first",
		deviceId: device.deviceId,
		project: "sample",
		agent: "reader",
		objective: "读取清单",
		write: false,
	};
	const values = new Map<string, { status: "done"; text: string }>();
	const requests = new Map<string, typeof task & { previousJobId?: string; path?: string }>([["m1", task]]);
	const authority = {
		active: (id: string) => requests.has(id),
		read: (id: string) => requests.get(id),
		result: (id: string) => values.get(id),
		save: (id: string, value: { status: "done"; text: string }) => {
			values.set(id, value);
		},
	};
	const submit = service.bindDirect(owner, "test", authority);
	await service.heartbeat(h.token, { ready: ["reader"] });
	const ref = (await submit("m1"))!;
	expect(await submit("m1")).toEqual(ref);
	expect(await service.jobs(owner)).toHaveLength(1);
	await expect(service.submit(owner, { ...input, sessionId: ref.sessionId })).rejects.toMatchObject({
		code: "invalid_request",
	});
	service = await h.restart();
	const resume = service.bindDirect(owner, "test", authority);
	const job = (await service.claim(h.token, {}))!;
	expect(job.objective).toBe(task.objective);
	const lease = { jobId: job.jobId, lease: job.lease };
	await service.ack(h.token, lease);
	await service.start(h.token, lease);
	const result = { ...lease, status: "done" as const, text: "合成回执" };
	const receipt = await service.result(h.token, result);
	expect(receipt.state).toBe("delivered");
	expect(await service.result(h.token, result)).toEqual(receipt);
	expect(values.get("m1")?.text).toBe(result.text);
	requests.set("m2", { ...task, previousJobId: job.jobId });
	await resume("m2");
	const next = (await service.claim(h.token, { supportsResume: true }))!;
	expect(next.previousJobId).toBe(job.jobId);
	await service.cancel(owner, next.jobId);
	await expect(service.ack(h.token, { jobId: next.jobId, lease: next.lease })).rejects.toThrow();
	requests.set("m3", { ...task, write: true, path: "test.txt" });
	await expect(resume("m3")).rejects.toMatchObject({ code: "forbidden" });
});

test.each(["sending", "discovering", "waiting"] as const)(
	"降权只中断原写调用，未开工且重启不重发（%s）",
	async (phase) => {
		const h = fixture();
		const { service, queue, host } = h;
		const { token, deviceId } = service.pair(
			service.invite(owner, {
				name: "writer",
				project: "sample",
				agents: ["reader"],
				defaultAgent: "reader",
				write: true,
			}),
		);
		await service.heartbeat(token, { ready: ["reader"] });
		const restrict = () => service.heartbeat(token, { ready: ["reader"], readOnly: true });
		let req: DeviceRequest;
		host.send = async (_owner, _session, prompt, _key, beforeSend) => {
			beforeSend();
			const { round, targets } = JSON.parse(prompt);
			req = {
				requestEventId: "request",
				callId: "call",
				task: { round, target: targets[0].target, objective: "修改标题", write: true, path: "demo.txt" },
			};
			if (phase === "sending") await restrict();
			return "user";
		};
		let first = true;
		host.discover = async () => {
			if (first && phase === "discovering") await restrict();
			first = false;
			return req;
		};
		host.verify = async () => req;
		const stop = vi.fn(async () => {
			throw Error("中断回执未知");
		});
		host.interruptPending = async (_turn, reserve) => {
			await reserve();
			await stop();
		};
		const sent = await service.submit(owner, { ...input, deviceId });
		await tick();
		if (phase === "waiting") {
			expect(queue.jobs(owner)[0]?.state).toBe("awaiting_approval");
			vi.spyOn(host, "verify").mockResolvedValueOnce(undefined);
			await restrict();
			await tick();
			expect(stop).not.toHaveBeenCalled();
			expect(queue.turns()).toHaveLength(1);
			await service.jobs(owner);
			await tick();
			expect(queue.jobs(owner)[0]?.state).toBe("revoked");
		} else {
			expect(service.isCancelled(owner, { sessionId: input.sessionId, ...sent })).toBe(true);
			expect(queue.jobs(owner)).toEqual([]);
		}
		expect(queue.turns()).toEqual([]);
		expect(stop).toHaveBeenCalledOnce();
		const restarted = await h.restart();
		await restarted.jobs(owner);
		await tick();
		expect(await restarted.claim(token, {})).toBeNull();
		expect(stop).toHaveBeenCalledOnce();
	},
);

test("直派修改仍需批准，规划作业不降级成普通任务", async () => {
	const { service, host } = fixture();
	const device = service.pair(
		service.invite(owner, {
			name: "writer",
			project: "sample",
			agents: ["reader"],
			defaultAgent: "reader",
			write: true,
		}),
	);
	await service.heartbeat(device.token, { ready: ["reader"] });
	const task = { chain: "write", deviceId: device.deviceId, project: "sample", agent: "reader", objective: "修改标题" };
	let active = true;
	const submit = service.bindDirect(owner, "test", {
		active: () => active,
		read: (id) => (id === "write" ? { ...task, write: true, path: "demo.txt" } : { ...task, write: false, plan: true }),
		result: () => undefined,
		save: () => {
			throw Error("未授权");
		},
	});
	const turn = (await submit("write"))!;
	const row = (await service.jobForTurn(owner, turn))!;
	expect(row.state).toBe("awaiting_approval");
	host.approveNextWrite = vi.fn(async () => () => row.jobId);
	expect(await service.claim(device.token, { autoWrite: true })).toBeNull();
	expect(host.approveNextWrite).not.toHaveBeenCalled();
	expect(await service.claim(device.token, {})).toBeNull();
	expect((await service.preview(owner, row.jobId)).path).toBe("demo.txt");
	await service.approve(owner, row.jobId);
	const write = (await service.claim(device.token, {}))!;
	const ref = { jobId: write.jobId, lease: write.lease };
	await service.ack(device.token, ref);
	active = false;
	await expect(service.start(device.token, ref)).rejects.toMatchObject({ code: "conflict" });
	await service.cancel(owner, write.jobId);
	active = true;
	await submit("plan");
	const plan = await service.claim(device.token, { supportsPlanning: true });
	expect(plan).toMatchObject({ plan: true, write: false });
	await service.cancel(owner, plan!.jobId);
	await submit("old-worker");
	expect(await service.claim(device.token, {})).toBeNull();
});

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

async function autoWriteFixture() {
	const { service, host, queue } = fixture();
	const { deviceId, token } = service.pair(
		service.invite(owner, {
			name: "writer",
			project: "sample",
			agents: ["reader"],
			defaultAgent: "reader",
			write: true,
			autoWrite: true,
		}),
	);
	await service.heartbeat(token, { ready: ["reader"] });
	const task = {
		chain: "write",
		deviceId,
		project: "sample",
		agent: "reader",
		objective: "修改标题",
		write: true,
		path: "demo.txt",
	};
	const submit = service.bindDirect(owner, "test", {
		active: () => true,
		read: () => task,
		result: () => undefined,
		save: () => {
			throw Error("不应提交结果");
		},
	});
	const turn = (await submit("write"))!;
	const { jobId } = (await service.jobForTurn(owner, turn))!;
	return { service, host, queue, deviceId, token, jobId, task, submit };
}

test("配对和本次领单均启用自动写入才向宿主请求审批，开工前仍须核对原任务", async () => {
	const { service, host, deviceId, token, jobId, task } = await autoWriteFixture();
	expect(await service.claim(token, { autoWrite: true })).toBeNull();
	host.approveNextWrite = vi.fn(async () => () => jobId);
	expect(await service.claim(token, {})).toBeNull();
	expect(host.approveNextWrite).not.toHaveBeenCalled();
	const claimed = (await service.claim(token, { autoWrite: true }))!;
	expect(host.approveNextWrite).toHaveBeenCalledWith(owner, deviceId, expect.any(AbortSignal));
	expect(claimed).toMatchObject({ deviceId, jobId, write: true, path: task.path });
	const ref = { jobId, lease: claimed.lease };
	await service.ack(token, ref);
	task.path = "other.txt";
	await expect(service.start(token, ref)).rejects.toMatchObject({ code: "conflict" });
});

test("空轮询期间新到的写作业会唤醒本机，在同一次领取中核验并批准", async () => {
	const { service, host, queue, token, jobId, submit } = await autoWriteFixture();
	await service.cancel(owner, jobId);
	host.approveNextWrite = vi.fn(async () => {
		const next = queue.jobs(owner).find((job) => job.state === "awaiting_approval");
		return next ? () => next.jobId : undefined;
	});
	const disconnect = new AbortController();
	const pending = service.claim(token, { autoWrite: true, waitMs: 15000 }, disconnect.signal);
	await tick();
	expect(host.approveNextWrite).toHaveBeenCalledOnce();
	const turn = (await submit("next"))!;
	await tick();
	disconnect.abort();
	const next = queue.jobForTurn(owner, turn)!;
	expect(await pending).toMatchObject({ jobId: next.jobId, write: true });
	expect(next.state).toBe("claimed");
	expect(host.approveNextWrite).toHaveBeenCalledTimes(2);
});

test("宿主证据晚于入队通知时，等待截止仍能重新预览并领取", async () => {
	vi.useFakeTimers();
	try {
		const { service, host, token, jobId } = await autoWriteFixture();
		let visible = false;
		host.approveNextWrite = vi.fn(async () => (visible ? () => jobId : undefined));
		const pending = service.claim(token, { autoWrite: true, waitMs: 5000 });
		await vi.advanceTimersByTimeAsync(4999);
		expect(host.approveNextWrite).toHaveBeenCalledOnce();
		visible = true;
		await vi.advanceTimersByTimeAsync(1);
		expect(await pending).toMatchObject({ jobId });
		expect(host.approveNextWrite).toHaveBeenCalledTimes(2);
	} finally {
		vi.useRealTimers();
	}
});

test("长轮询复用仍有效的预览，每次尝试都同步复核", async () => {
	const { service, host, token, jobId } = await autoWriteFixture();
	await service.heartbeat(token, { ready: [] });
	const recheck = vi.fn(() => jobId);
	host.approveNextWrite = vi.fn(async () => recheck);
	const pending = service.claim(token, { autoWrite: true, waitMs: 15000 });
	await tick();
	await service.heartbeat(token, { ready: ["reader"] });
	expect(await pending).toMatchObject({ jobId });
	expect(host.approveNextWrite).toHaveBeenCalledOnce();
	expect(recheck).toHaveBeenCalledTimes(2);
});

test("长轮询唤醒后重新核对写入意图，断开时不留下批准", async () => {
	const { service, host, queue, token, jobId } = await autoWriteFixture();
	await service.heartbeat(token, { ready: [] });
	const recheck = vi.fn().mockReturnValueOnce(jobId);
	host.approveNextWrite = vi
		.fn<NonNullable<DeviceDispatchHost["approveNextWrite"]>>()
		.mockResolvedValueOnce(recheck)
		.mockResolvedValue(undefined);
	const disconnect = new AbortController();
	const pending = service.claim(token, { autoWrite: true, waitMs: 15000 }, disconnect.signal);
	await tick();
	expect(recheck).toHaveBeenCalledOnce();
	await service.heartbeat(token, { ready: ["reader"] });
	await tick();
	disconnect.abort();
	expect(await pending).toBeNull();
	expect(host.approveNextWrite).toHaveBeenCalledTimes(2);
	expect(recheck).toHaveBeenCalledTimes(2);
	expect(queue.job(owner, jobId).state).toBe("awaiting_approval");
});

test("预览期间断线立即释放轮询槽，迟到的预览不能批准或抢走作业", async () => {
	const { service, host, queue, token, jobId } = await autoWriteFixture();
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const late = vi.fn(() => jobId);
	host.approveNextWrite = vi.fn(async () => {
		await gate;
		return late;
	});
	const disconnect = new AbortController();
	const pending = service.claim(token, { autoWrite: true, waitMs: 15000 }, disconnect.signal);
	await tick();
	expect(host.approveNextWrite).toHaveBeenCalledOnce();
	disconnect.abort();
	await tick();
	try {
		expect(await service.claim(token, {})).toBeNull();
	} finally {
		release();
	}
	expect(await pending).toBeNull();
	await tick();
	expect(late).not.toHaveBeenCalled();
	expect(queue.job(owner, jobId).state).toBe("awaiting_approval");
	expect(await service.claim(token, { autoWrite: true })).toMatchObject({ jobId });
});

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

test("发题期间撤权，恢复同一受理事件但不再派单", async () => {
	const { service, host, queue, restart } = fixture();
	const send = vi.spyOn(host, "send").mockImplementation(async (_owner, _id, _text, _key, begin) => {
		begin();
		service.revoke(owner, service.devices(owner)[0]!.deviceId);
		return "accepted";
	});
	const accepted = await service.submit(owner, input);
	const ref = { ...accepted, sessionId: input.sessionId };
	expect(service.isCancelled(owner, ref)).toBe(true);
	expect(queue.pending()).toHaveLength(0);
	expect(queue.turns()).toHaveLength(0);
	expect(queue.jobs(owner)).toHaveLength(0);
	const resumed = await restart();
	expect(await resumed.recoverSubmission(owner, input)).toBeUndefined();
	expect(await resumed.recoverSubmission(owner, input, true)).toEqual(accepted);
	expect(await resumed.submit(owner, input)).toEqual(accepted);
	expect(send).toHaveBeenCalledOnce();
});

test("未授权目标终止轮次，不再等待下一次发现", async () => {
	const { service, host, queue } = fixture();
	vi.spyOn(host, "discover").mockImplementation(async ({ round }) => ({
		requestEventId: "bad",
		callId: "call",
		task: { round, target: "not-authorized", objective: "test" },
	}));
	const ref = { ...(await service.submit(owner, input)), sessionId: input.sessionId };
	await tick();
	expect(service.isCancelled(owner, ref)).toBe(true);
	expect(queue.jobs(owner)).toHaveLength(0);
	expect(queue.turns()).toHaveLength(0);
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
