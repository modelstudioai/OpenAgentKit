import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as nextTick } from "node:timers/promises";
import type { DeviceRoutingInput, DeviceRoutingPolicy, DeviceSubmission } from "@openagentkit/device-sdk/routing";
import type { DeviceAgent, DeviceRef } from "@openagentkit/device-server";
import { DeviceDispatchService, DeviceQueue } from "@openagentkit/device-server";
import { KitError, type LocalToolOutput, type SessionEvent } from "@openagentkit/sdk/protocol";
import { expect, it, onTestFinished, vi } from "vitest";
import { SessionHistoryService } from "../src/service/shared/session/session-history.ts";
import type { UsageLimitRequest } from "../src/service/shared/usage/usage-accounting.ts";
import { KitDispatchHost } from "../src/service/staff/device-adapter.ts";
import { migrateSqliteSchema } from "../src/store/db.ts";
import { testConfig } from "./helpers/config.ts";
import { createKitServices } from "./helpers/services.ts";
import { seedUsageMember } from "./helpers/usage-member.ts";

const owner = "dispatch-owner";
const thread = "thrd_worker";
const output = { status: "done", text: "已核实 74f8" } as const;
type Selection = {
	target: string;
	device: string;
	project: string;
	agent: DeviceAgent;
	online: boolean;
	ready: boolean;
	local?: boolean;
};
type Message = { round: string; request: string; targets: Selection[]; explicitAgent?: DeviceAgent };

function toolEvent(event_id: string, call_id: string, body: object, reply = false): SessionEvent {
	return {
		type: reply ? "function_call_output" : "function_call",
		event_id,
		role: reply ? "tool" : "assistant",
		metadata: { thread_id: thread, event_status: "completed" },
		content: [{ type: "data", data: { call_id, ...body } }],
	};
}

// 测试宿主按配对信息生成候选，不解释用户原文。业务触发规则由宿主自己的测试覆盖。
function select({ text, targets, previousTarget, explicitAgent }: DeviceRoutingInput) {
	const shown = targets.filter((t) =>
		previousTarget ? t.target === previousTarget : explicitAgent ? t.agent === explicitAgent : t.isDefault,
	);
	return { request: text, targets: shown.map((t) => t.target), relayTarget: shown.at(-1)?.target };
}

// 只替换 Provider 的历史和读写回执，实际使用员工会话、用量准入、设备账本和授权检查。
async function setup(policy: DeviceRoutingPolicy | null = select) {
	const dir = mkdtempSync(join(tmpdir(), "dispatch-"));
	const db = new DatabaseSync(":memory:");
	await migrateSqliteSchema(db);
	const services = createKitServices(testConfig({ KIT_GATEWAY: "mock", KIT_DATA_DIR: dir }), db);
	const { gateway, kitSessions } = services;
	const timestamp = new Date().toISOString();
	await seedUsageMember(
		db,
		{
			member_id: owner,
			username: owner,
			display_name: "测试成员",
			has_password: true,
			status: "active",
			created_at: timestamp,
			updated_at: timestamp,
		},
		"unused",
	);
	await services.catalog.upsert({ slug: "devices", display_name: "paired", remote_agent_id: "agent_mock_assistant" });
	await services.catalog.setStatus("devices", "listed");
	const { session_id: sessionId } = await kitSessions.create(owner, { agent_slug: "devices" });
	const events: SessionEvent[] = [];
	const prompts: Message[] = [];
	const control = {
		chosen: "MacBook",
		write: false,
		deviceAgent: true,
		withhold: false,
		pendingIds: [] as string[],
		expected: undefined as SessionEvent | undefined,
	};
	const send = vi.spyOn(gateway, "sendMessage").mockImplementation(async (_, input) => {
		const envelope: Message = JSON.parse(input.text.split("\n").at(-1)!);
		prompts.push(envelope);
		const index = prompts.length;
		const turn = `turn-${index}`;
		const request = `req-${index}`;
		const call = `call-${index}`;
		const target = envelope.targets.find((item) => item.device === control.chosen)?.target ?? "unknown";
		events.push(
			{
				type: "message",
				role: "user",
				event_id: turn,
				metadata: { thread_id: thread },
				content: [{ type: "text", text: input.text }],
			},
			toolEvent(request, call, {
				name: "run_local_agent",
				arguments: {
					round: envelope.round,
					target,
					objective: control.write ? "修改已核准标题" : "核对校验码",
					path: "note.md",
					write: control.write,
				},
			}),
		);
		control.pendingIds = [call];
		return { event_ids: [turn] };
	});
	vi.spyOn(gateway, "getLocalTools").mockImplementation(async () => ({
		mode: "unsupported",
		deviceAgent: control.deviceAgent,
		status: "idle",
		requiresAction: !!control.pendingIds.length,
		pendingIds: [...control.pendingIds],
	}));
	vi.spyOn(gateway, "listEvents").mockImplementation(async () => ({
		events: structuredClone(events),
		next_page_token: null,
	}));
	const post = vi.spyOn(gateway, "sendFunctionOutput").mockImplementation(async (_, result: LocalToolOutput) => {
		const event = toolEvent(`out-${result.call_id}`, result.call_id, { output: result.output }, true);
		event.is_error = result.is_error;
		control.expected = event;
		if (control.withhold) throw new KitError("provider_error", "确认响应丢失");
		events.push(event);
		control.pendingIds = [];
		return { event_ids: [event.event_id!] };
	});

	const time = { value: Date.now() };
	const accounting = {
		request: async (session: string, key: string) =>
			db
				.prepare("SELECT * FROM kit_usage_limit_requests WHERE session_id=? AND request_key=?")
				.get(session, key) as unknown as UsageLimitRequest | undefined,
	};
	const open = () => new DeviceQueue(join(dir, "worker.sqlite"), { now: () => time.value, leaseMs: 1000 });
	const create = (queue: DeviceQueue) => {
		const service = new DeviceDispatchService(
			queue,
			new KitDispatchHost(kitSessions, gateway, new SessionHistoryService(gateway), accounting),
			{ ttlMs: 120_000 },
		);
		if (policy) service.bindRoutingPolicy(policy);
		return service;
	};
	let queue = open();
	let service = create(queue);
	const restart = async () => {
		await service.onModuleDestroy();
		queue.close();
		queue = open();
		service = create(queue);
	};
	onTestFinished(async () => {
		await service.onModuleDestroy();
		queue.close();
		await services.close();
		if (db.isOpen) db.close();
		rmSync(dir, { force: true, recursive: true });
	});
	async function pair(name: string, defaultAgent: DeviceAgent, write = true) {
		const { code } = service.invite(owner, { name, defaultAgent, agents: ["codex", "qoder"], project: "demo", write });
		const device = service.pair({ code });
		await service.heartbeat(device.token, { ready: ["codex", "qoder"] });
		return device;
	}
	const book = await pair("MacBook", "codex"),
		mini = await pair("mini", "qoder", false);
	const submit = async (
		text = "请读 MacBook 的 note.md",
		previousJobId?: string,
		extra: Pick<DeviceSubmission, "agent" | "deviceId"> = {},
	) => {
		const request = { sessionId, text, clientMessageId: randomUUID(), previousJobId, ...extra };
		const turn = await service.submit(owner, request);
		await nextTick();
		return { request, turn };
	};
	const job = async (text?: string, previousJobId?: string, extra?: Pick<DeviceSubmission, "agent" | "deviceId">) => {
		const { turn } = await submit(text, previousJobId, extra);
		const find = () => queue.jobs(owner, sessionId).find((j) => j.round === turn.round);
		await expect.poll(find, { interval: 10 }).toBeDefined();
		return find()!;
	};
	const ack = async (token = book.token) => {
		const item = await service.claim(token, {});
		if (!item) throw new Error("未领取到作业");
		const ref = { jobId: item.jobId, lease: item.lease };
		await service.ack(token, ref);
		return ref;
	};
	const started = async () => {
		const item = await job();
		const ref = await ack();
		await service.start(book.token, ref);
		return { item, ref };
	};
	const finish = (ref: DeviceRef) => service.result(book.token, { ...ref, ...output });
	const refresh = async () => {
		await service.jobs(owner, sessionId);
		await nextTick();
	};
	return {
		get service() {
			return service;
		},
		gateway,
		sessions: services.sessions,
		get queue() {
			return queue;
		},
		book,
		mini,
		sessionId,
		prompts,
		send,
		post,
		events,
		control,
		time,
		pair,
		submit,
		job,
		ack,
		started,
		finish,
		refresh,
		restart,
	};
}

it("MA 可看两台设备的默认执行器和本机标记，唯一目标接单，重查候选不变", async () => {
	const h = await setup();
	h.control.chosen = "mini";
	const { request, turn } = await h.submit("请读 mini 的 note.md");
	const payload = h.prompts[0]!;
	expect(payload.targets).toEqual([
		expect.objectContaining({ device: "MacBook", agent: "codex", local: false }),
		expect.objectContaining({ device: "mini", agent: "qoder", local: true }),
	]);
	expect(JSON.stringify(payload)).not.toContain(h.mini.deviceId);
	expect(JSON.stringify(payload)).not.toContain(h.book.token);
	await h.pair("late-device", "qoder");
	await h.restart();
	expect(await h.service.submit(owner, request)).toEqual(turn);
	expect(h.send).toHaveBeenCalledOnce();
	expect(h.queue.turns()[0]?.targets.some((x) => x.deviceId === h.mini.deviceId)).toBe(true);
	await h.refresh();
	const [job] = h.queue.jobs(owner, h.sessionId);
	expect(job).toMatchObject({ agent: "qoder", project: "demo", deviceId: h.mini.deviceId, round: turn.round });
	expect(await h.service.claim(h.book.token, {})).toBeNull();
	const ref = await h.ack(h.mini.token);
	await expect(h.service.start(h.book.token, ref)).rejects.toMatchObject({ code: "conflict" });
	await h.service.start(h.mini.token, ref);
	const answer = await h.service.result(h.mini.token, { ...ref, ...output });
	expect(answer).toMatchObject({ state: "delivered", settled: true });
	expect(h.post.mock.calls[0]?.[1]).toMatchObject({
		call_id: "call-1",
		session_thread_id: thread,
		request_event_id: "req-1",
	});
});

it("发题已受理但登记中断，重启自动核对受理账本并恢复原始执行范围，不重新路由或发题", async () => {
	const choose = vi.fn((input: DeviceRoutingInput) => ({ ...select(input), allowed: [select(input).targets[0]!] }));
	const h = await setup(choose);
	const req = { sessionId: h.sessionId, text: "独立恢复用的私有正文", clientMessageId: randomUUID() };
	vi.spyOn(h.queue, "remember").mockImplementationOnce(() => {
		throw new Error("模拟登记前崩溃");
	});
	await expect(h.service.submit(owner, req)).rejects.toThrow("模拟登记前崩溃");
	const [plan] = h.queue.pending();
	expect(plan?.targets).toEqual([expect.objectContaining({ deviceId: h.book.deviceId })]);
	expect(JSON.stringify(plan)).not.toContain(req.text);
	await h.pair("late-device", "qoder");
	await h.restart();
	await h.refresh();
	await h.refresh();
	const [job] = h.queue.jobs(owner);
	expect(job).toMatchObject({ round: plan!.round, deviceId: h.book.deviceId, expiresAt: plan!.expiresAt });
	expect(h.queue.turns()[0]?.targets).toEqual(plan!.targets);
	expect(h.queue.pending()).toEqual([]);
	expect(await h.service.submit(owner, req)).toEqual({ round: plan!.round, turnEventId: "turn-1" });
	expect(choose).toHaveBeenCalledOnce();
	expect(h.send).toHaveBeenCalledOnce();
	expect(await h.service.claim(h.mini.token, {})).toBeNull();
	const ref = await h.ack();
	await h.service.start(h.book.token, ref);
	expect(await h.finish(ref)).toMatchObject({ state: "delivered" });
	expect(h.post).toHaveBeenCalledOnce();
});

it("可信渠道指定执行器，后续任务沿用设备与执行器，显式换机或改派先停止", async () => {
	const h = await setup();
	const first = await h.job("请读 MacBook 的 note.md", undefined, { agent: "qoder" });
	expect(first.agent).toBe("qoder");
	expect(h.prompts[0]).toMatchObject({ request: "请读 MacBook 的 note.md", explicitAgent: "qoder" });
	await h.service.heartbeat(h.book.token, { ready: ["codex"] });
	expect(await h.service.claim(h.book.token, {})).toBeNull();
	await h.service.heartbeat(h.book.token, { ready: ["qoder"] });
	const ref = await h.ack();
	await h.service.start(h.book.token, ref);
	await h.finish(ref);
	await expect(h.submit("请继续", first.jobId, { agent: "codex" })).rejects.toMatchObject({ code: "conflict" });
	await expect(h.submit("继续", first.jobId, { deviceId: h.mini.deviceId })).rejects.toMatchObject({
		code: "conflict",
	});
	const next = await h.job("继续核对 note.md", first.jobId);
	expect(next).toMatchObject({ deviceId: h.book.deviceId, agent: "qoder", previousJobId: first.jobId });
	expect(JSON.stringify(h.prompts.at(-1))).not.toContain(first.jobId);
	await h.restart();
	expect(await h.service.claim(h.book.token, {})).toBeNull();
	const resumed = await h.service.claim(h.book.token, { supportsResume: true });
	expect(resumed).toMatchObject({ jobId: next.jobId, previousJobId: first.jobId, agent: "qoder" });
	await expect(h.submit("重复使用旧的引用", first.jobId)).rejects.toMatchObject({ code: "conflict" });
	expect(h.prompts.at(-1)?.targets).toHaveLength(1);
	expect(h.prompts.at(-1)?.targets[0]?.target).not.toBe(first.target);
});

it("写入收到本人确认前不能领取，开工前 MA 原参数变化使许可失效", async () => {
	const h = await setup();
	h.control.write = true;
	const item = await h.job("请在 MacBook 修改 note.md 标题", undefined, { agent: "qoder" });
	expect(item.state).toBe("awaiting_approval");
	expect(await h.service.claim(h.book.token, {})).toBeNull();
	await expect(h.service.approve("other", item.jobId)).rejects.toMatchObject({ code: "not_found" });
	expect(await h.service.preview(owner, item.jobId)).toMatchObject({ write: true, path: "note.md", agent: "qoder" });
	await h.service.approve(owner, item.jobId);
	const ref = await h.ack();
	h.events[1] = toolEvent("req-1", "call-1", {
		name: "run_local_agent",
		arguments: {
			round: item.round,
			target: item.target,
			objective: "改了正文",
			path: "another.md",
			write: true,
		},
	});
	await expect(h.service.start(h.book.token, ref)).rejects.toMatchObject({ code: "conflict" });
	expect(h.queue.job(owner, item.jobId)).toMatchObject({ state: "expired" });
	expect(h.post).not.toHaveBeenCalled();
});

it("宿主仅允许首个候选但 MA 选了另一个真实候选，两端都不得开工", async () => {
	const h = await setup((input) => ({ ...select(input), allowed: select(input).targets.slice(0, 1) }));
	h.control.chosen = "mini";
	await h.submit("请读 MacBook 上的 note.md");
	expect(h.prompts[0]?.targets).toHaveLength(2);
	await h.refresh();
	expect(await h.service.claim(h.mini.token, {})).toBeNull();
	expect(await h.service.claim(h.book.token, {})).toBeNull();
});

it("策略排除了首个候选时，MA 选回被排除的设备也不得投递", async () => {
	const h = await setup((input) => ({ ...select(input), allowed: select(input).targets.slice(-1) }));
	await h.submit("不要在笔记本上执行，请检查另一台设备上的 note.md");
	await h.refresh();
	expect(h.prompts[0]?.targets).toHaveLength(2);
	expect(h.queue.jobs(owner, h.sessionId)).toHaveLength(0);
	expect(await h.service.claim(h.book.token, {})).toBeNull();
});

it("只读授权拒绝 MA 提出的写入，错误目标和未核验的 Agent 都不能接单", async () => {
	const h = await setup();
	h.control.chosen = "mini";
	h.control.write = true;
	await h.submit("请在 mini 修改 note.md 标题");
	await h.refresh();
	expect(h.queue.jobs(owner)).toHaveLength(0);
	h.control.pendingIds = [];
	h.control.chosen = "other";
	await h.submit("请读项目说明");
	await h.refresh();
	expect(h.queue.jobs(owner)).toHaveLength(0);
	h.control.pendingIds = [];
	h.control.deviceAgent = false;
	await expect(h.submit()).rejects.toMatchObject({ code: "invalid_request" });
	expect(h.send).toHaveBeenCalledTimes(2);
});

it.each(["换轮", "先收到结果", "中断", "跨线程", "过期", "更新 Agent", "历史已结束但详情待办过时"])(
	"%s 后旧作业不能开工",
	async (cause) => {
		const h = await setup();
		const job = await h.job();
		const ref = await h.ack();
		if (cause === "换轮")
			h.events.push({ type: "message", event_id: "new", role: "user", content: [{ type: "text", text: "下一轮" }] });
		if (cause === "先收到结果") h.events.push(toolEvent("old-result", "call-1", { output: "已执行" }, true));
		if (cause === "中断") h.events.push({ type: "interrupt", event_id: "stop" });
		if (cause === "跨线程") h.events[1]!.metadata = { thread_id: "sthr_2" };
		if (cause === "过期") h.time.value = job.expiresAt;
		if (cause === "更新 Agent") h.control.deviceAgent = false;
		if (cause === "历史已结束但详情待办过时")
			h.events.push({
				type: "session_status",
				event_id: "end-1",
				content: [{ type: "data", data: { session_status: "idle", stop_reason: { type: "end_turn" } } }],
			});
		await expect(h.service.start(h.book.token, ref)).rejects.toMatchObject({ code: "conflict" });
		expect(h.queue.job(owner, job.jobId).startedAt).toBeUndefined();
		expect(h.post).not.toHaveBeenCalled();
	},
);

it("同一结果并发到达只产生一次 Provider 输出，后续重放取得原回执", async () => {
	const h = await setup();
	const { item, ref } = await h.started();
	const races = await Promise.allSettled([h.finish(ref), h.finish(ref)]);
	expect(races.some((r) => r.status === "fulfilled")).toBe(true);
	const finished = await h.finish(ref);
	expect(finished).toEqual({ state: "delivered", receipt: h.queue.job(owner, item.jobId).receipt, settled: true });
	expect(h.post).toHaveBeenCalledOnce();
	await expect(
		h.service.result(h.book.token, { ...ref, status: "done", text: "冲突的另一个结果" }),
	).rejects.toMatchObject({ code: "conflict" });
	expect(h.post).toHaveBeenCalledOnce();
});

it("在途作业失联超过租约，原 Worker 重连后继续回报，不能重新开工", async () => {
	const h = await setup();
	const { item, ref } = await h.started();
	h.time.value += 2_000;
	await h.restart();
	expect(await h.service.heartbeat(h.book.token, { ready: ["codex"], ref })).toEqual({ cancelled: false });
	expect(h.queue.job(owner, item.jobId).state).toBe("unknown");
	expect(await h.service.claim(h.book.token, {})).toBeNull();
	await expect(h.service.start(h.book.token, ref)).rejects.toMatchObject({ code: "conflict" });
	expect(await h.finish(ref)).toMatchObject({ state: "delivered", settled: true });
	expect(h.post).toHaveBeenCalledOnce();
});

it("原结果已登记而待办暂不可见时保留回执，恢复后只允许提交同一结果", async () => {
	const h = await setup();
	const { ref } = await h.started();
	h.control.pendingIds = [];
	const ack = await h.finish(ref);
	expect(ack).toMatchObject({ state: "result", settled: false });
	expect(h.post).not.toHaveBeenCalled();
	await h.restart();
	h.control.pendingIds = ["call-1"];
	await expect(h.service.result(h.book.token, { ...ref, ...output, text: "其他结果" })).rejects.toMatchObject({
		code: "conflict",
	});
	expect(await h.finish(ref)).toEqual({ state: "delivered", settled: true, receipt: ack.receipt });
	expect(h.post).toHaveBeenCalledOnce();
});

it("丢失回填响应，跨重启只对账；跨线程、未完成、正文冲突的输出均不算成功", async () => {
	const h = await setup();
	const { item, ref } = await h.started();
	h.control.withhold = true;
	const ack = await h.finish(ref);
	const initial = h.queue.job(owner, item.jobId);
	expect(ack).toEqual({ state: "posting", receipt: initial.receipt, settled: false });
	expect(initial.state).toBe("posting");
	await h.restart();
	const valid = h.control.expected!;
	for (const invalid of [
		{ ...valid, metadata: { thread_id: "thrd_other", event_status: "completed" } },
		{ ...valid, metadata: { thread_id: thread, call_id: "other-call" } },
		{ ...valid, metadata: { thread_id: thread, event_status: "in_progress" } },
		{ ...valid, is_error: true },
		toolEvent("out-other", "call-1", { output: "不同回执" }, true),
	]) {
		h.events.push(invalid);
		expect(await h.finish(ref)).toMatchObject({ state: "posting", receipt: initial.receipt });
		h.events.pop();
	}
	const request = h.events[1]!;
	h.events[1] = { ...request, event_id: "different-request" };
	h.events.push(valid);
	expect(await h.finish(ref)).toMatchObject({ state: "posting" });
	h.events[1] = request;
	h.events.push({ ...valid, event_id: "duplicate-output" });
	expect(await h.finish(ref)).toMatchObject({ state: "posting" });
	h.events.splice(-2);
	await h.refresh();
	expect(h.queue.job(owner, item.jobId).state).toBe("posting");
	// 真实 MA 在收到回填时会先发一条 running，再出现对应输出。历史回查不得因此卡死。
	h.events.push(
		{
			type: "session_status",
			content: [
				{
					type: "data",
					data: {
						session_status: "idle",
						stop_reason: { type: "requires_action", pending_function_call_ids: ["call-1"] },
					},
				},
			],
		},
		{ type: "session_status", content: [{ type: "data", data: { session_status: "running" } }] },
		valid,
	);
	await h.refresh();
	expect(h.queue.job(owner, item.jobId)).toMatchObject({ state: "delivered", outputEventId: valid.event_id });
	expect(h.post).toHaveBeenCalledOnce();
});

it.each(["cancelled", "revoked", "expired"])("%s 后原作业仅留结果摘要和回执，无远端回填", async (state) => {
	const h = await setup();
	const { item, ref } = await h.started();
	if (state === "revoked") h.service.revoke(owner, h.book.deviceId);
	if (state === "cancelled") await h.service.cancel(owner, item.jobId);
	if (state === "expired") h.time.value = item.expiresAt;
	expect(await h.finish(ref)).toMatchObject({ state, settled: true });
	expect(h.queue.job(owner, item.jobId).receipt).toBeTruthy();
	expect(h.post).not.toHaveBeenCalled();
});

it("设备在开工前拒绝无效目标，拒绝事实可重启恢复，后续任务不会堵在队首", async () => {
	const h = await setup();
	const item = await h.job();
	const claimed = await h.service.claim(h.book.token, {});
	if (!claimed) throw new Error("预期收到任务");
	const ref = { jobId: claimed.jobId, lease: claimed.lease };
	expect(() => h.service.reject(h.mini.token, { ...ref, reason: "invalid_target" })).toThrow();
	expect(h.service.reject(h.book.token, { ...ref, reason: "invalid_target" })).toEqual({ ok: true });
	await expect(h.service.ack(h.book.token, ref)).rejects.toMatchObject({ code: "conflict" });
	await h.restart();
	await h.refresh();
	await expect.poll(() => h.post.mock.calls.length).toBe(1);
	expect(h.post.mock.calls[0]?.[1]).toMatchObject({ is_error: true });
	expect(h.queue.job(owner, item.jobId).startedAt).toBeUndefined();
	await h.refresh();
	expect(h.queue.job(owner, item.jobId).state).toBe("delivered");
	const next = await h.job();
	expect((await h.service.claim(h.book.token, {}))?.jobId).toBe(next.jobId);
});

it("未绑定策略时多台设备不能猜，显式 ID 仅缩小本人的范围，不解释正文或切换执行器", async () => {
	const h = await setup(null);
	await expect(h.submit()).rejects.toMatchObject({ code: "invalid_request" });
	await expect(h.submit("核对文件", undefined, { deviceId: randomUUID() })).rejects.toMatchObject({
		code: "invalid_request",
	});
	expect(h.send).not.toHaveBeenCalled();
	const text = "【执行器】请读 MacBook 的 note.md";
	const item = await h.job(text, undefined, { deviceId: h.book.deviceId });
	expect(item).toMatchObject({ deviceId: h.book.deviceId, agent: "codex" });
	expect(h.prompts[0]?.request).toBe(text);
	expect(h.prompts[0]?.targets).toHaveLength(1);
	expect(h.prompts[0]?.targets[0]).not.toHaveProperty("local");
});

it("未绑定策略时仅有一台有效设备就使用配对默认值，撤销的目标不再参与", async () => {
	const h = await setup(null);
	h.service.revoke(owner, h.mini.deviceId);
	await expect(h.submit("继续", undefined, { deviceId: h.mini.deviceId })).rejects.toMatchObject({
		code: "invalid_request",
	});
	expect(await h.job()).toMatchObject({ deviceId: h.book.deviceId, agent: "codex" });
});

it("授权视图不包含设备 ID、写权限和会员信息，已绑定策略不可再次覆盖", async () => {
	const policy = vi.fn(select);
	const h = await setup(policy);
	expect(() => h.service.bindRoutingPolicy(select)).toThrow();
	const { turn, request } = await h.submit("核实授权", undefined, { deviceId: h.book.deviceId });
	const input = policy.mock.calls[0]![0];
	expect(policy.mock.contexts[0]).toBeUndefined();
	expect(Object.isFrozen(input.targets)).toBe(true);
	expect(input.targets).toHaveLength(2);
	expect(input.targets.every((t) => Object.isFrozen(t) && t.device === "MacBook")).toBe(true);
	for (const hidden of [owner, h.book.token, h.book.deviceId, h.mini.deviceId, "writable", "write"])
		expect(JSON.stringify(input)).not.toContain(hidden);
	expect(h.service.roundFor(owner, request)).toBe(turn.round);
	for (const changed of [{ text: "另一条消息" }, { agent: "qoder" as const }, { deviceId: h.mini.deviceId }]) {
		expect(h.service.roundFor(owner, { ...request, ...changed })).not.toBe(turn.round);
	}
});

it("策略伪造引用、扩大展示集合、改写任务、覆盖执行器或提升写权限一律拒绝", async () => {
	let attempt = 0;
	const h = await setup((input) => {
		const real = input.targets[0]!.target,
			other = input.targets[1]!.target;
		const valid = { request: input.text, targets: [real] };
		return [
			{ ...valid, targets: ["0".repeat(24)] },
			{ ...valid, allowed: [other] },
			{ ...valid, request: "不相关的新请求" },
			{ ...valid, targets: [other] },
			{ ...valid, writable: true },
			{ ...valid, relayTarget: other },
			{ ...valid, allowed: [] },
		][attempt++]!;
	});
	for (let i = 0; i < 7; ++i)
		await expect(h.submit("核对", undefined, { agent: "codex", deviceId: h.book.deviceId })).rejects.toMatchObject({
			code: "invalid_request",
		});
	expect(h.send).not.toHaveBeenCalled();
	expect(h.queue.turns()).toHaveLength(0);
});

it("并发的同一回填若已核实终态，较慢的请求也取得原回执", async () => {
	const h = await setup();
	const { ref } = await h.started();
	let unlock!: () => void;
	const slow = new Promise<void>((resolve) => {
		unlock = resolve;
	});
	const get = vi.mocked(h.gateway.getLocalTools);
	get.mockImplementationOnce(async () => {
		await slow;
		return { mode: "unsupported", status: "idle", deviceAgent: true, requiresAction: false, pendingIds: [] };
	});
	const first = h.finish(ref);
	await nextTick();
	const second = await h.finish(ref);
	unlock();
	expect(second).toMatchObject({ state: "delivered", settled: true });
	await expect(first).resolves.toEqual(second);
	expect(h.post).toHaveBeenCalledOnce();
});

it("原会话在设备回填复核期间中断，即使中断已结束也不能提交旧结果", async () => {
	const h = await setup();
	const { item } = await h.started();
	const stop = vi.spyOn(h.gateway, "interrupt").mockResolvedValue(undefined);
	const reserve = vi.fn(() => true);
	const result = h.sessions.submitDeviceResult(
		h.sessionId,
		{
			call_id: item.callId,
			request_event_id: item.requestEventId,
			session_thread_id: item.threadId,
			output: "测试回执",
			is_error: false,
		},
		() => h.sessions.interrupt(h.sessionId),
		reserve,
	);
	await expect(result).rejects.toMatchObject({ code: "conflict" });
	expect(stop).toHaveBeenCalledOnce();
	expect(reserve).not.toHaveBeenCalled();
	expect(h.post).not.toHaveBeenCalled();
});
