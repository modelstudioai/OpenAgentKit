import { createHash } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { setImmediate } from "node:timers/promises";
import type { ClarificationResponse, LocalToolOutput, SessionEvent } from "@openagentkit/sdk/protocol";
import { expect, it, onTestFinished, vi } from "vitest";
import { GatewaySendRejectedError } from "../src/gateway/shared/send-error.ts";
import { localToolSession } from "./helpers/local-tool-session.ts";

const catalog = JSON.stringify({
	tools: [{ type: "function", name: "kit_local_mcp_lookup", description: "读取", parameters: { type: "object" } }],
});

function request(call_id: string, name: string, args: object): SessionEvent {
	return {
		type: "function_call",
		event_id: `req_${call_id}`,
		role: "assistant",
		content: [{ type: "data", data: { call_id, name, arguments: JSON.stringify(args) } }],
	};
}

function result(call_id: string, output: string): SessionEvent {
	return {
		type: "function_call_output",
		event_id: `out_${call_id}`,
		role: "tool",
		content: [{ type: "data", data: { call_id, output } }],
	};
}

function barrier() {
	let release!: () => void;
	const wait = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { wait, release };
}

// 保留真实会话订阅、历史核对和用量账本，控制 Provider 的两项待办和受理时序。
async function setup(localKind: "catalog" | "call" = "call") {
	const { services, id } = await localToolSession();
	const { sessions, gateway, buffers, usageLimits } = services;
	const pending = new Set(["local", "ask"]);
	const status = (): SessionEvent => ({
		event_id: `status_${pending.size}`,
		type: "session_status",
		metadata: {
			status: "idle",
			stop_reason: pending.size
				? { type: "requires_action", pending_function_call_ids: [...pending] }
				: { type: "end_turn" },
		},
	});
	const history: SessionEvent[] = [{ event_id: "turn", type: "message", role: "user" }];
	if (localKind === "call") {
		history.push(
			request("catalog", "kit_local_catalog", {}),
			result("catalog", catalog),
			request("local", "kit_local_call", { name: "kit_local_mcp_lookup", arguments: { path: "A" } }),
		);
	} else history.push(request("local", "kit_local_catalog", {}));
	history.push(
		request("ask", "kit_ask_user", { questions: [{ id: "where", type: "text", prompt: "保存到哪里？" }] }),
		status(),
	);
	const detail = vi.fn(async () => ({
		mode: "preset" as const,
		clarification: true,
		status: "idle",
		requiresAction: pending.size > 0,
		pendingIds: [...pending],
	}));
	gateway.getLocalTools = detail;
	gateway.listEvents = async () => ({ events: structuredClone(history), next_page_token: null });
	const accept = async (_sessionId: string, input: LocalToolOutput) => {
		pending.delete(input.call_id);
		const event = result(input.call_id, input.output);
		history.push(event, status());
		return { event_ids: [event.event_id!] };
	};
	const send = vi.fn(accept);
	gateway.sendFunctionOutput = send;
	const output = {
		request_event_id: "req_local",
		call_id: "local",
		is_error: false,
		output: localKind === "catalog" ? catalog : "synthetic",
	};
	const answer: ClarificationResponse = {
		request_event_id: "req_ask",
		call_id: "ask",
		...(localKind === "catalog"
			? { status: "skipped", answers: [] }
			: { status: "submitted", answers: [{ questionId: "where", text: "本机" }] }),
	};
	const authorize = vi.fn(async () => {});
	const submit = () => sessions.submitLocalToolOutput(id, output, authorize);
	const reply = () => sessions.submitClarification(id, answer, authorize);
	const ledger = () => usageLimits.functionSubmission(id, output);
	return { id, sessions, buffers, gateway, submit, reply, send, accept, detail, history, authorize, ledger, output };
}

it.each(["first", "interrupted", "late", "reused"])(
	"Inbox 新轮可回答澄清，不能沿用旧轮本机授权（%s）",
	async (mode) => {
		const f = await setup("catalog");
		const before: SessionEvent[] = [];
		if (mode !== "first") {
			before.push({ event_id: "old", type: "message", role: "user" });
			if (mode === "interrupted") before.push({ event_id: "stop", type: "interrupt" });
			if (mode === "reused")
				before.push(
					{ ...request("ask", "kit_ask_user", {}), event_id: "old-ask" },
					{ ...result("ask", "旧答案"), event_id: "old-output" },
				);
			before.push({
				event_id: "end",
				type: "session_status",
				metadata: { status: "idle", stop_reason: mode === "interrupted" ? "interrupted" : "end_turn" },
			});
		}
		const input: SessionEvent = {
			event_id: "new",
			type: "message",
			role: "user",
			metadata: { kit_delivery: mode === "late" ? "next_turn" : "steer", ma_delivery: "delivered" },
		};
		f.history.splice(0, 1, ...before, { event_id: "start", type: "session_status", metadata: { status: "running" } });
		f.history.splice(mode === "late" ? -1 : before.length, 0, input);
		f.buffers.replace(f.id, f.history);
		expect((await f.sessions.localTools(f.id)).pending).toEqual([]);
		expect((await f.sessions.clarifications(f.id)).pending).toMatchObject([{ request_event_id: "req_ask" }]);
		await expect(f.reply()).resolves.toEqual({ event_ids: ["out_ask"] });
		expect(f.send).toHaveBeenCalledOnce();
		expect(f.send.mock.calls[0]?.[1]).toMatchObject({ request_event_id: "req_ask", call_id: "ask" });
	},
);

it("当前轮中断后迟到的排队回显不能重新激活问题", async () => {
	const f = await setup("catalog");
	f.history.splice(0, 1, { event_id: "start", type: "session_status", metadata: { status: "running" } });
	f.history.splice(
		-1,
		0,
		{ event_id: "stop", type: "interrupt" },
		{
			event_id: "input",
			type: "message",
			role: "user",
			metadata: { kit_delivery: "next_turn", ma_delivery: "delivered" },
		},
	);
	f.buffers.replace(f.id, f.history);
	expect((await f.sessions.clarifications(f.id)).pending).toEqual([]);
	expect(f.send).not.toHaveBeenCalled();
});

it.each([undefined, "thrd_main"])("同一轮主线程表示变化可核对待办，回填保留原请求字段（起始 %s）", async (thread) => {
	const f = await setup("catalog");
	const request = f.history.find((e) => e.event_id === "req_local")!;
	request.metadata = { thread_id: thread };
	const before = await f.sessions.localTools(f.id);
	expect(before.pending).toHaveLength(1);
	expect(before.pending[0]?.session_thread_id).toBe(thread);
	request.metadata = { thread_id: thread ? undefined : "thrd_main" };
	f.send.mockResolvedValueOnce({ event_ids: ["out_local"] });
	const submit = () => f.sessions.submitLocalToolOutput(f.id, { ...f.output, session_thread_id: thread }, f.authorize);
	await expect(submit()).resolves.toEqual({ event_ids: ["out_local"] });
	expect(f.send.mock.calls[0]?.[1].session_thread_id).toBe(thread);
	expect((await f.sessions.localTools(f.id)).pending).toEqual([]);
	await expect(submit()).rejects.toMatchObject({ code: "conflict" });
	expect(f.send).toHaveBeenCalledOnce();
});

it.each(["catalog", "ask"] as const)("冲突的 %s 调用身份不能出现在任一相关待办中", async (which) => {
	const f = await setup("catalog");
	const id = which === "catalog" ? "local" : "ask";
	f.history.find((e) => e.event_id === `req_${id}`)!.metadata = { call_id: id === "local" ? "ask" : "local" };
	expect((await f.sessions.localTools(f.id)).pending).toEqual([]);
	expect((await f.sessions.clarifications(f.id)).pending).toEqual([]);
	await expect(f.submit()).rejects.toMatchObject({ code: "conflict" });
	await expect(f.reply()).rejects.toMatchObject({ code: "conflict" });
	expect(f.send).not.toHaveBeenCalled();
});

const storedKey = (thread?: string) =>
	`function:${createHash("sha256")
		.update(JSON.stringify([thread, "req", "call"]))
		.digest("hex")}`;
const acceptedOutput = { request_event_id: "req", call_id: "call", output: "ok", is_error: false };
it.each([undefined, "thrd_main"])("用量账本识别旧主线程键 %s，锁内拒绝重新发送与未知回执", async (thread) => {
	const {
		id,
		services: { usageLimits },
		db,
	} = await localToolSession();
	const payload = { ...acceptedOutput, session_thread_id: thread ? undefined : "thrd_main" };
	const hash = createHash("sha256")
		.update(JSON.stringify([false, "ok"]))
		.digest("hex");
	const seed = db.prepare(
		"INSERT INTO kit_usage_limit_requests(session_id,request_key,member_id,request_hash,status,event_ids,created_at) VALUES (?,?,?,?,?,?,?)",
	);
	seed.run(id, storedKey(thread), "owner", hash, "accepted", '["ack"]', new Date().toISOString());
	const send = vi.fn(async () => ({ event_ids: ["second"] }));
	const submit = () => usageLimits.runFunctionOutput(id, payload, send, async () => {});
	expect(await usageLimits.functionSubmission(id, payload)).toBe("accepted");
	await expect(submit()).resolves.toEqual({ event_ids: ["ack"] });
	expect(await usageLimits.functionSubmission(id, { ...payload, session_thread_id: "thrd_other" })).toBeUndefined();
	db.prepare("UPDATE kit_usage_limit_requests SET status='uncertain' WHERE session_id=?").run(id);
	await expect(submit()).rejects.toMatchObject({ code: "conflict" });
	seed.run(id, storedKey(payload.session_thread_id), "owner", hash, "settled", '["other"]', new Date().toISOString());
	await expect(submit()).rejects.toMatchObject({ code: "conflict" });
	expect(send).not.toHaveBeenCalled();
});

it("主线程别名并发通过同一成员锁，只有一笔实际提交", async () => {
	const {
		id,
		services: { usageLimits },
	} = await localToolSession();
	const post = vi.fn(async () => ({ event_ids: ["ack"] }));
	const results = await Promise.all(
		[undefined, "thrd_main"].map((session_thread_id) =>
			usageLimits.runFunctionOutput(id, { ...acceptedOutput, session_thread_id }, post, async () => {}),
		),
	);
	expect(results).toEqual([{ event_ids: ["ack"] }, { event_ids: ["ack"] }]);
	expect(post).toHaveBeenCalledOnce();
});

it.each(["catalog", "call"] as const)(
	"同批 %s 与澄清按会话串行回填，重复请求被拦截，下一项使用缩减后的待办",
	async (kind) => {
		const { submit, reply, send, accept, detail } = await setup(kind);
		const entered = barrier();
		const resume = barrier();
		send.mockImplementationOnce(async (...args) => {
			entered.release();
			await resume.wait;
			return accept(...args);
		});
		const [first, second] = kind === "catalog" ? [submit, reply] : [reply, submit];
		const inFlight = first();
		await entered.wait;
		const before = detail.mock.calls.length;
		const queued = second();
		try {
			await expect(first()).rejects.toMatchObject({
				code: "conflict",
				details: { phase: "queue", reason: "duplicate", submission_state: "not_sent" },
			});
			await setImmediate();
			expect(detail).toHaveBeenCalledTimes(before);
			expect(send).toHaveBeenCalledOnce();
		} finally {
			resume.release();
		}
		await Promise.all([inFlight, queued]);
		const sent = send.mock.calls.map(([, input]) => input);
		expect(sent.map(({ call_id }) => call_id)).toEqual(kind === "catalog" ? ["local", "ask"] : ["ask", "local"]);
		expect((await detail.mock.results[before]!.value).pendingIds).toEqual([sent[1]!.call_id]);
		expect(JSON.parse(sent.find(({ call_id }) => call_id === "ask")!.output)).toMatchObject({
			status: kind === "catalog" ? "skipped" : "submitted",
		});
	},
);

it.each(["history_behind", "buffer_changed", "detail_changed"] as const)(
	"%s 时只读重查，状态稳定后才写一次",
	async (change) => {
		const { id, buffers, gateway, detail, submit, send } = await setup();
		const diagnostics = channel("openagentkit.function-output");
		const observed: unknown[] = [];
		const capture = (data: unknown) => observed.push(data);
		diagnostics.subscribe(capture);
		onTestFinished(() => {
			diagnostics.unsubscribe(capture);
		});
		const list = gateway.listEvents;
		let injected = false;
		gateway.listEvents = async (...args) => {
			const page = await list(...args);
			// 订阅水合之后才制造偏差，使首次匹配确实看到不一致的历史和实时缓存。
			if (detail.mock.calls.length && !injected) {
				injected = true;
				if (change === "history_behind") page.events = page.events.filter((event) => event.event_id !== "req_local");
				else if (change === "buffer_changed")
					buffers.append(id, { type: "message", role: "assistant", event_id: "progress" });
				else
					detail.mockResolvedValueOnce({
						mode: "preset",
						status: "running",
						requiresAction: false,
						clarification: true,
						pendingIds: [],
					});
			}
			return page;
		};
		await expect(submit()).resolves.toEqual({ event_ids: ["out_local"] });
		expect(observed).toMatchObject([
			{ event: "recheck", phase: "match", reason: change, submission_state: "not_sent", recheck_count: 1 },
			{ event: "result", submission_state: "accepted", recheck_count: 1 },
		]);
		expect(JSON.stringify(observed)).not.toMatch(/req_local|synthetic|kit_local_mcp_lookup/);
		expect(send).toHaveBeenCalledOnce();
	},
);

it("水合与首次查询均未见请求正文，详情和历史状态仍列为待办时等历史追上", async () => {
	const { gateway, detail, submit, send } = await setup();
	const list = gateway.listEvents;
	let hydratedWithoutCall = false;
	let matchedWithoutCall = false;
	gateway.listEvents = async (...args) => {
		const page = await list(...args);
		if (!matchedWithoutCall) {
			if (!detail.mock.calls.length) hydratedWithoutCall = true;
			else matchedWithoutCall = true;
			page.events = page.events.filter((event) => event.event_id !== "req_local");
		}
		return page;
	};
	await expect(submit()).resolves.toEqual({ event_ids: ["out_local"] });
	expect(hydratedWithoutCall && matchedWithoutCall).toBe(true);
	expect(send).toHaveBeenCalledOnce();
});

it("清单受理后待办暂退为 running，等澄清重新出现再提交跳过", async () => {
	const { submit, reply, detail, send } = await setup("catalog");
	await expect(submit()).resolves.toEqual({ event_ids: ["out_local"] });
	detail.mockResolvedValueOnce({
		mode: "preset",
		status: "running",
		clarification: true,
		requiresAction: false,
		pendingIds: [],
	});
	await expect(reply()).resolves.toEqual({ event_ids: ["out_ask"] });
	expect(send.mock.calls.map(([, input]) => input.call_id)).toEqual(["local", "ask"]);
});

it("中断使正在核对和排队的回填同时失效，即使 Provider 仍返回原待办", async () => {
	const { id, sessions, gateway, submit, reply, detail, send } = await setup();
	const entered = barrier();
	const resume = barrier();
	const read = gateway.getLocalTools;
	gateway.getLocalTools = async (sessionId) => {
		entered.release();
		await resume.wait;
		return read(sessionId);
	};
	gateway.interrupt = async () => undefined;
	const interrupted = { code: "conflict", details: { reason: "interrupted", submission_state: "not_sent" } };
	const checking = expect(submit()).rejects.toMatchObject(interrupted);
	await entered.wait;
	const queued = expect(reply()).rejects.toMatchObject(interrupted);
	try {
		await setImmediate();
		await sessions.interrupt(id);
	} finally {
		resume.release();
	}
	await Promise.all([checking, queued]);
	expect((await detail()).pendingIds).toEqual(["local", "ask"]);
	expect(send).not.toHaveBeenCalled();
});

it("准入后相同调用的参数改变，丢弃旧输出并回滚发送账本", async () => {
	const { id, buffers, history, authorize, submit, ledger, send } = await setup();
	authorize.mockImplementationOnce(async () => {
		const changed = request("local", "kit_local_call", { name: "kit_local_mcp_lookup", arguments: { path: "B" } });
		history[history.findIndex((event) => event.event_id === changed.event_id)] = changed;
		buffers.append(id, changed);
	});
	await expect(submit()).rejects.toMatchObject({
		code: "conflict",
		details: { reason: "target_changed", submission_state: "not_sent" },
	});
	expect(send).not.toHaveBeenCalled();
	expect(await ledger()).toBeUndefined();
});

it("Provider 明确拒绝的 409 保留来源，回滚账本且不自动重发", async () => {
	const { send, submit, ledger } = await setup();
	send.mockRejectedValueOnce(new GatewaySendRejectedError(409));
	await expect(submit()).rejects.toMatchObject({
		code: "provider_error",
		details: { phase: "provider", provider_status: 409, submission_state: "rejected", request_rejected: true },
	});
	expect(send).toHaveBeenCalledOnce();
	expect(await ledger()).toBeUndefined();
});

it("Provider 已受理但仍回显旧待办，账本阻止重复提交", async () => {
	const { send, submit, ledger } = await setup();
	send.mockResolvedValueOnce({ event_ids: ["out_local"] });
	await expect(submit()).resolves.toEqual({ event_ids: ["out_local"] });
	expect(await ledger()).toBe("accepted");
	await expect(submit()).rejects.toMatchObject({
		code: "conflict",
		details: { reason: "already_completed", submission_state: "not_sent" },
	});
	expect(send).toHaveBeenCalledOnce();
});

it("发送断连时保留未知结果，待办未变也不能重复写入", async () => {
	const { send, submit, ledger } = await setup();
	send.mockRejectedValueOnce(new Error("disconnect"));
	await expect(submit()).rejects.toMatchObject({
		code: "conflict",
		details: { phase: "provider", submission_state: "unknown" },
	});
	expect(await ledger()).toBe("uncertain");
	await expect(submit()).rejects.toMatchObject({
		code: "conflict",
		details: { reason: "unknown", submission_state: "unknown" },
	});
	expect(send).toHaveBeenCalledOnce();
});
