import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as nextTick } from "node:timers/promises";
import { DeviceDispatchService, DeviceQueue } from "@openagentkit/device-server";
import { KitError, type SessionEvent } from "@openagentkit/sdk/protocol";
import { expect, it, onTestFinished, vi } from "vitest";
import { SessionHistoryService } from "../src/service/shared/session/session-history.ts";
import type { UsageLimitRequest } from "../src/service/shared/usage/usage-accounting.ts";
import { KitDispatchHost } from "../src/service/staff/device-adapter.ts";
import { DeviceHost } from "../src/service/staff/device-host.ts";
import { migrateSqliteSchema } from "../src/store/db.ts";
import { testConfig } from "./helpers/config.ts";
import { createKitServices } from "./helpers/services.ts";
import { seedUsageMember } from "./helpers/usage-member.ts";

const owner = "employee";
const text = "合成结果";
function assistant(event_id: string, answer: string): SessionEvent {
	return {
		event_id,
		type: "message",
		role: "assistant",
		content: [{ type: "text", text: answer }],
		metadata: { event_status: "completed" },
	};
}

async function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "kit-channel-"));
	const db = new DatabaseSync(":memory:");
	await migrateSqliteSchema(db);
	const services = createKitServices(testConfig({ KIT_GATEWAY: "mock", KIT_DATA_DIR: dir }), db);
	const { gateway, kitSessions } = services;
	const now = new Date().toISOString();
	await seedUsageMember(
		db,
		{
			member_id: owner,
			username: owner,
			display_name: "Channel",
			status: "active",
			has_password: true,
			created_at: now,
			updated_at: now,
		},
		"unused",
	);
	await services.catalog.upsert({ slug: "channel", display_name: "Channel", remote_agent_id: "agent_mock_assistant" });
	await services.catalog.setStatus("channel", "listed");
	const { session_id: sessionId } = await kitSessions.create(owner, { agent_slug: "channel" });
	const history = new SessionHistoryService(gateway);
	const queue = new DeviceQueue(join(dir, "workers.sqlite"));
	const accounting = {
		request: vi.fn(
			async (id: string, key: string) =>
				db
					.prepare("SELECT * FROM kit_usage_limit_requests WHERE session_id=? AND request_key=?")
					.get(id, key) as unknown as UsageLimitRequest | undefined,
		),
	};
	const dispatch = new DeviceDispatchService(queue, new KitDispatchHost(kitSessions, gateway, history, accounting));
	const device = dispatch.pair({
		code: dispatch.invite(owner, {
			name: "station",
			project: "notes",
			defaultAgent: "reader",
			agents: ["reader", "editor-v2"],
			write: false,
		}).code,
	});
	await dispatch.heartbeat(device.token, { ready: ["reader", "editor-v2"] });
	const trace: SessionEvent[] = [];
	const state = { pending: "", ask: false, hideHistory: false };
	let serial = 0;
	const getSession = gateway.getSession.bind(gateway);
	vi.spyOn(gateway, "getSession").mockImplementation(async (id) => {
		const data = await getSession(id);
		return data && { ...data, status: "idle", stop_reason: { type: state.pending ? "requires_action" : "end_turn" } };
	});
	vi.spyOn(gateway, "getLocalTools").mockImplementation(async () => ({
		mode: "unsupported",
		deviceAgent: true,
		status: "idle",
		requiresAction: !!state.pending,
		pendingIds: state.pending ? [state.pending] : [],
	}));
	vi.spyOn(gateway, "listEvents").mockImplementation(async () => ({
		events: state.hideHistory ? [] : structuredClone(trace),
		next_page_token: null,
	}));
	const submit = vi.spyOn(gateway, "sendMessage").mockImplementation(async (_id, input) => {
		serial++;
		const payload = JSON.parse(input.text.split("\n").at(-1)!);
		const turn = `turn-${serial}`;
		trace.push({ type: "message", event_id: turn, role: "user", content: [{ type: "text", text: input.text }] });
		if (state.ask) trace.push(assistant(`ask-${serial}`, "请问要读哪一份文件？"));
		else {
			state.pending = `call-${serial}`;
			trace.push({
				event_id: `request-${serial}`,
				type: "function_call",
				role: "assistant",
				content: [
					{
						type: "data",
						data: {
							name: "run_local_agent",
							call_id: state.pending,
							arguments: {
								round: payload.round,
								target: payload.targets[0].target,
								objective: "核对指定文件",
								path: "note.md",
								write: false,
							},
						},
					},
				],
			});
		}
		return { event_ids: [turn] };
	});
	vi.spyOn(gateway, "sendFunctionOutput").mockImplementation(async (_id, result) => {
		const event_id = `output-${serial}`;
		trace.push(
			{
				event_id,
				type: "function_call_output",
				role: "tool",
				is_error: result.is_error,
				content: [{ type: "data", data: { call_id: state.pending, output: result.output } }],
			},
			assistant(`answer-${serial}`, text),
		);
		state.pending = "";
		return { event_ids: [event_id] };
	});
	const interrupt = vi.spyOn(gateway, "interrupt").mockImplementation(async () => {
		state.pending = "";
		return undefined;
	});
	const bind = (id = owner) =>
		new DeviceHost({ owner: id, workspace: "sandbox" }, dispatch, history, gateway, kitSessions);
	const service = bind();
	const submission = { sessionId, clientMessageId: "message-1", text: "查看 note.md", agent: "editor-v2" };
	const finish = async (status: "done" | "unknown" = "done") => {
		await nextTick();
		const job = await dispatch.claim(device.token, {});
		if (!job) throw new Error("未接到设备任务");
		const identity = { jobId: job.jobId, lease: job.lease };
		await dispatch.ack(device.token, identity);
		await dispatch.start(device.token, identity);
		const receipt = await dispatch.result(device.token, {
			...identity,
			status,
			text: status === "done" ? "设备已读取 RESULT-74" : "设备结果待本人核对",
		});
		expect(receipt.state).toBe("delivered");
		return job;
	};
	onTestFinished(async () => {
		await dispatch.onModuleDestroy();
		queue.close();
		await services.close();
		if (db.isOpen) db.close();
		rmSync(dir, { recursive: true, force: true });
	});

	return {
		service,
		submission,
		finish,
		trace,
		state,
		submit,
		interrupt,
		dispatch,
		accounting,
		bind,
		queue,
		device,
		gateway,
		kitSessions,
		usage: services.usageLimits,
	};
}

it("宿主只核验成员自己的原轮，不能更换请求或冒领回执", async () => {
	const h = await fixture();
	const sent = await h.service.submit(h.submission, vi.fn());
	expect(await h.service.recover(h.submission)).toEqual(sent);
	expect(await h.service.recover({ ...h.submission, text: "替换内容" })).toBeUndefined();
	await expect(h.bind("other").recover(h.submission)).rejects.toBeDefined();
	const saved = h.trace[0]!;
	h.trace[0] = { ...saved, content: [{ type: "text", text: "替换正文" }] };
	expect(await h.service.recover(h.submission)).toBeUndefined();
	h.trace[0] = saved;
	const reply = await h.finish();
	const ref = { sessionId: h.submission.sessionId, ...sent };
	expect(reply.agent).toBe("editor-v2");
	expect(await h.service.verifyResult(ref, reply.jobId, reply.deviceId, "RESULT-74")).toBe(true);
	expect(await h.service.verifyResult(ref, reply.jobId, reply.deviceId, "RESULT-75")).toBe(false);
	expect(await h.service.verifyResult(ref, reply.jobId, "another", "RESULT-74")).toBe(false);
	expect(await h.service.preview(ref)).toEqual({ text, outcome: "done", jobId: reply.jobId });
	await expect(h.service.preview({ ...ref, round: "wrong" })).rejects.toBeDefined();
	await expect(h.bind("other").preview(ref)).rejects.toBeDefined();
	h.trace.splice(2, 0, h.trace[2]!);
	await expect(h.service.preview(ref)).rejects.toBeDefined();
	expect(h.submit).toHaveBeenCalledOnce();
});

it("渠道前缀只处理一次，进入 MA 后的异常不能当作确定未发送", async () => {
	const h = await fixture();
	const release = vi.fn();
	h.dispatch.bindRoutingPolicy((input) => ({ request: input.text.slice(1), targets: [input.targets[0]!.target] }));
	await expect(h.service.submit(h.submission, release)).rejects.toMatchObject({ code: "invalid_request" });
	expect(release).toHaveBeenCalledOnce();
	expect(h.submit).not.toHaveBeenCalled();
});

it("未知执行结果不被当作成功，其他人的取消无效", async () => {
	const h = await fixture();
	const turn = await h.service.submit(h.submission, vi.fn());
	const ref = { ...turn, sessionId: h.submission.sessionId };
	await expect(h.bind("other").cancel(ref)).rejects.toBeDefined();
	await h.finish("unknown");
	expect((await h.service.preview(ref)).outcome).toBe("unknown");
	expect(h.interrupt).not.toHaveBeenCalled();
});

it("无设备调用时仅返回同轮主线程终态回复", async () => {
	const h = await fixture();
	h.state.ask = true;
	const turn = await h.service.submit(h.submission, vi.fn());
	const ref = { ...turn, sessionId: h.submission.sessionId };
	expect(await h.service.preview(ref)).toMatchObject({ outcome: "none", text: "请问要读哪一份文件？" });
	await expect(h.service.preview({ ...ref, round: "wrong" })).rejects.toMatchObject({ code: "conflict" });
	await expect(h.service.preview({ ...ref, turnEventId: "earlier" })).rejects.toBeDefined();
	h.trace[0]!.content = [{ type: "text", text: JSON.stringify({ round: turn.round, request: "已改写" }) }];
	await expect(h.service.preview(ref)).rejects.toMatchObject({ code: "conflict" });
});

it("原用户消息尚未回显时先按轮取消，迟到的待办不能再入队", async () => {
	const h = await fixture();
	h.state.hideHistory = true;
	const turn = await h.service.submit(h.submission, vi.fn());
	const ref = { ...turn, sessionId: h.submission.sessionId };
	await nextTick();
	expect(h.queue.turns()).toHaveLength(1);
	await expect(h.service.cancel({ ...ref, round: "wrong" })).rejects.toMatchObject({ code: "not_found" });
	await h.service.cancel(ref);
	expect(h.interrupt).not.toHaveBeenCalled();
	h.state.hideHistory = false;
	await h.dispatch.jobs(owner);
	await nextTick();
	expect(h.queue.turns()).toEqual([]);
	expect(h.queue.jobs(owner)).toEqual([]);
	expect(await h.service.recover(h.submission)).toBeUndefined();
	expect(h.submit).toHaveBeenCalledOnce();
});

it("受理至登记之间掉线，回查必须同时匹配主账本、原消息和提交意图", async () => {
	const h = await fixture();
	vi.spyOn(h.queue, "remember").mockImplementationOnce(() => {
		throw new Error("模拟设备侧库暂不可用");
	});
	const rejected = vi.fn();
	await expect(h.service.submit(h.submission, rejected)).rejects.toThrow("模拟设备侧库暂不可用");
	expect(rejected).not.toHaveBeenCalled();
	const record = (await h.accounting.request(h.submission.sessionId, `message:${h.submission.clientMessageId}`))!;
	for (const diff of [
		{ status: "uncertain" as const },
		{ member_id: "other" },
		{ request_hash: "invalid" },
		{ event_ids: '["turn-1","turn-2"]' },
	]) {
		h.accounting.request.mockResolvedValueOnce({ ...record, ...diff });
		expect(await h.service.recover(h.submission)).toBeUndefined();
	}
	h.state.hideHistory = true;
	await expect(h.service.submit(h.submission, rejected)).rejects.toMatchObject({ code: "request_pending" });
	expect(rejected).not.toHaveBeenCalled();
	expect(h.queue.turns()).toEqual([]);
	h.state.hideHistory = false;
	const accepted = await h.service.recover(h.submission);
	expect(accepted).toMatchObject({ turnEventId: "turn-1" });
	const job = await h.finish();
	expect(job.agent).toBe("editor-v2");
	expect(h.submit).toHaveBeenCalledOnce();
});

it("额度在实际发送前拒绝，释放本轮占位并允许使用原 ID 重试", async () => {
	const h = await fixture();
	const release = vi.fn();
	vi.spyOn(h.usage, "runSend").mockRejectedValueOnce(new KitError("quota_exceeded", "模拟本地额度不足"));
	await expect(h.service.submit(h.submission, release)).rejects.toMatchObject({ code: "quota_exceeded" });
	expect(h.submit).not.toHaveBeenCalled();
	expect(release).toHaveBeenCalledOnce();
	expect(h.queue.pending()).toHaveLength(0);
	const accepted = await h.service.submit(h.submission, release);
	expect(accepted.turnEventId).toBeTruthy();
	expect(h.submit).toHaveBeenCalledOnce();
	expect(release).toHaveBeenCalledOnce();
});

it("已调用上游后即使也报额度错误，不能释放或重发不明结果", async () => {
	const h = await fixture();
	const release = vi.fn();
	h.submit.mockRejectedValueOnce(new KitError("quota_exceeded", "模拟同名上游异常"));
	await expect(h.service.submit(h.submission, release)).rejects.toBeDefined();
	expect(h.submit).toHaveBeenCalledOnce();
	expect(release).not.toHaveBeenCalled();
	expect(h.queue.pending()).toHaveLength(1);
	await expect(h.service.submit(h.submission, release)).rejects.toMatchObject({ code: "request_pending" });
	expect(h.submit).toHaveBeenCalledOnce();
	expect(release).not.toHaveBeenCalled();
});

it("已回填结果不能当作成功取消，回填未确认时只允许对账", async () => {
	const h = await fixture();
	const turn = await h.service.submit(h.submission, vi.fn());
	const ref = { ...turn, sessionId: h.submission.sessionId };
	const original = h.queue.delivered.bind(h.queue);
	const delivered = vi.spyOn(h.queue, "delivered").mockImplementation(() => {});
	await nextTick();
	const job = await h.dispatch.claim(h.device.token, {});
	if (!job) throw new Error("未领取到作业");
	const lease = { jobId: job.jobId, lease: job.lease };
	await h.dispatch.ack(h.device.token, lease);
	await h.dispatch.start(h.device.token, lease);
	const result = await h.dispatch.result(h.device.token, { ...lease, status: "done", text: "ok" });
	expect(result.state).toBe("posting");
	await expect(h.service.cancel(ref)).rejects.toMatchObject({ code: "request_pending" });
	original(...delivered.mock.calls[0]!);
	await expect(h.service.cancel(ref)).resolves.toBe("completed");
	expect(h.interrupt).not.toHaveBeenCalled();
});

it("发题前临时无法核验版本时释放渠道占位，未调用 MA", async () => {
	const h = await fixture();
	const reject = vi.fn();
	vi.mocked(h.gateway.getLocalTools).mockRejectedValueOnce(
		new KitError("provider_error", "暂不可用", { retryable: true }),
	);
	await expect(h.service.submit(h.submission, reject)).rejects.toMatchObject({ code: "provider_error" });
	expect(reject).toHaveBeenCalledOnce();
	expect(h.submit).not.toHaveBeenCalled();
	expect(h.queue.pending()).toEqual([]);
});

it("受理后补查失败只延迟发现，恢复后仍能从原事件领取且不重发", async () => {
	const h = await fixture();
	const reject = vi.fn();
	const inspect = vi.mocked(h.gateway.getLocalTools);
	inspect
		.mockResolvedValueOnce({
			mode: "unsupported",
			deviceAgent: true,
			status: "idle",
			requiresAction: false,
			pendingIds: [],
		})
		.mockRejectedValueOnce(new KitError("provider_error", "暂不可用", { retryable: true }));
	const ref = await h.service.submit(h.submission, reject);
	await nextTick();
	expect(h.queue.turns()).toHaveLength(1);
	expect(h.queue.jobs(owner)).toHaveLength(0);
	const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6000);
	try {
		await h.dispatch.jobs(owner);
		await nextTick();
		const job = await h.finish();
		expect(job.agent).toBe("editor-v2");
		expect(h.queue.job(owner, job.jobId).round).toBe(ref.round);
	} finally {
		clock.mockRestore();
	}
	expect(h.submit).toHaveBeenCalledOnce();
	expect(reject).not.toHaveBeenCalled();
});

it("同轮并发冲突不能证明首个请求未发送，临时准入失败仅释放本次全新请求", async () => {
	const h = await fixture();
	let release!: () => void;
	const blocker = new Promise<void>((resolve) => {
		release = resolve;
	});
	const original = h.submit.getMockImplementation()!;
	h.submit.mockImplementationOnce(async (...args) => {
		await blocker;
		return original(...args);
	});
	const firstReject = vi.fn(),
		againReject = vi.fn(),
		otherReject = vi.fn();
	const first = h.service.submit(h.submission, firstReject);
	try {
		await expect.poll(() => h.submit.mock.calls.length, { interval: 5 }).toBe(1);
		await expect(h.service.submit(h.submission, againReject)).rejects.toMatchObject({ code: "conflict" });
		await expect(
			h.service.submit({ ...h.submission, clientMessageId: "next-message" }, otherReject),
		).rejects.toMatchObject({ code: "conflict" });
	} finally {
		release();
		await first;
	}
	expect(firstReject).not.toHaveBeenCalled();
	expect(againReject).not.toHaveBeenCalled();
	expect(otherReject).toHaveBeenCalledOnce();
	expect(h.submit).toHaveBeenCalledOnce();
});

it("发题预检期间撤权，冻结候选失败且确无相同意图，渠道可以释放本次占位", async () => {
	const h = await fixture();
	const release = vi.fn();
	vi.mocked(h.gateway.getLocalTools).mockImplementationOnce(async () => {
		h.queue.revoke(owner, h.device.deviceId);
		return { mode: "unsupported", deviceAgent: true, status: "idle", requiresAction: false, pendingIds: [] };
	});
	await expect(h.service.submit(h.submission, release)).rejects.toMatchObject({ code: "unauthorized" });
	expect(release).toHaveBeenCalledOnce();
	expect(h.submit).not.toHaveBeenCalled();
	expect(h.queue.pending()).toEqual([]);
});

it("同一轮在身份预检期间并发，第二次校验暂时失败不能释放首份占位", async () => {
	const h = await fixture();
	let unlock!: () => void;
	const wait = new Promise<void>((resolve) => {
		unlock = resolve;
	});
	const access = h.kitSessions.requireSession.bind(h.kitSessions);
	const auth = vi.spyOn(h.kitSessions, "requireSession");
	auth
		.mockImplementationOnce(async (...args) => {
			await wait;
			return access(...args);
		})
		.mockRejectedValueOnce(new KitError("provider_error", "临时失败", { retryable: true }));
	const released = vi.fn();
	const first = h.service.submit(h.submission, released);
	try {
		await expect(h.service.submit(h.submission, released)).rejects.toBeDefined();
	} finally {
		unlock();
		await first;
	}
	expect(released).not.toHaveBeenCalled();
	expect(h.submit).toHaveBeenCalledOnce();
});
