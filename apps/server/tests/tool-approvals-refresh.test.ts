import { deriveApprovalState, type SessionEvent } from "@openagentkit/sdk/protocol";
import { describe, expect, it, vi } from "vitest";
import { createMockGateway } from "../src/module/gateways.ts";
import { SessionHistoryService } from "../src/service/shared/session/session-history.ts";
import { ToolApprovalService } from "../src/service/shared/session/tool-approvals.ts";
import { createEventBufferRegistry } from "../src/utils/event-buffer.ts";

function latch<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((yes) => {
		resolve = yes;
	});
	return { promise, resolve };
}
const request = (batch: string): SessionEvent => ({
	event_id: `request-${batch}`,
	type: "tool_approval_request",
	content: [
		{
			type: "data",
			data: {
				batch_id: batch,
				call_id: "call",
				name: "write_file",
				arguments: { path: "/tmp/file" },
				tool_type: "builtin",
			},
		},
	],
});
const read = (id: string): SessionEvent => ({
	event_id: id,
	type: "tool_approval_request",
	role: "assistant",
	content: [
		{
			type: "data",
			data: {
				batch_id: "b",
				call_id: "call",
				name: "read",
				tool_type: "builtin",
				arguments: { file_path: "/mnt/session/file" },
			},
		},
	],
});
const status = (batch: string | null, id = "status"): SessionEvent => ({
	event_id: id,
	type: "session_status",
	metadata: {
		event_status: "completed",
		status: batch ? "idle" : "running",
		stop_reason: batch ? { type: "requires_action", pending_batch_id: batch, pending_call_ids: ["call"] } : null,
	},
});
const message = (text: string): SessionEvent => ({
	event_id: "message",
	type: "message",
	role: "assistant",
	content: [{ type: "text", text }],
	metadata: { event_status: "completed" },
});

function setup() {
	const gateway = createMockGateway();
	const buffers = createEventBufferRegistry();
	const history = [request("old"), status("old"), message("旧正文")];
	buffers.seed("s", history);
	const reading = latch<void>();
	const finish = latch<void>();
	gateway.listEvents = vi.fn(async () => {
		reading.resolve();
		await finish.promise;
		return { events: history, next_page_token: null };
	});
	gateway.respondToolApproval = vi.fn(async () => ({ event_ids: ["response"] }));
	return {
		gateway,
		buffers,
		reading,
		finish,
		approvals: new ToolApprovalService(gateway, new SessionHistoryService(gateway), buffers),
	};
}

describe("审批刷新与实时快照交叉", () => {
	it.each([true, false])("同名审批换轮仍可拒绝，旧决定不能沿用（新轮已见 running %s）", async (running) => {
		const gateway = createMockGateway();
		const buffers = createEventBufferRegistry();
		const events: SessionEvent[] = [request("b"), status("b")];
		gateway.listEvents = async () => ({ events, next_page_token: null });
		gateway.respondToolApproval = vi.fn(async () => ({ event_ids: ["ok"] }));
		const service = new ToolApprovalService(gateway, new SessionHistoryService(gateway), buffers);
		buffers.replace("s", events);
		const old = { batch_id: "b", call_id: "call", request_event_id: "request-b", result: "deny" } as const;
		await service.respond("s", old);
		events.push(
			{
				event_id: "decision",
				type: "tool_approval_response",
				content: [{ type: "data", data: { batch_id: "b", call_id: "call", result: "deny" } }],
			},
			{ event_id: "end", type: "session_status", metadata: { status: "idle", stop_reason: "end_turn" } },
			{ event_id: "queued", type: "message", role: "user", metadata: { kit_delivery: "next_turn" } },
			...(running ? [status(null, "running")] : []),
			{ ...request("b"), event_id: "new-request" },
			status("b", "new-status"),
		);
		buffers.replace("s", events);
		expect((await service.list("s")).requests).toMatchObject([
			{ request_event_id: "new-request", actionable: true, status: "pending" },
		]);
		await expect(service.respond("s", old)).rejects.toMatchObject({ code: "conflict" });
		await service.respond("s", { ...old, request_event_id: "new-request" });
		expect(gateway.respondToolApproval).toHaveBeenCalledTimes(2);
		expect(gateway.respondToolApproval).toHaveBeenLastCalledWith("s", {
			batch_id: "b",
			call_id: "call",
			result: "deny",
		});
	});

	it.each(["next_turn", "steer"])(
		"已核实的 %s 新轮可人工批准内置只读工具，提交和重试绑定具体请求",
		async (kit_delivery) => {
			const gateway = createMockGateway();
			const buffers = createEventBufferRegistry();
			const round = (id: string): SessionEvent[] => [
				{
					...message("读取文件"),
					role: "user",
					event_id: id,
					metadata: { kit_delivery, ma_delivery: "delivered", event_status: "completed" },
				},
				status(null, "run-" + id),
				read("request-" + id),
				status("b", "waiting-" + id),
			];
			const history: SessionEvent[] = [...round("a")];
			gateway.listEvents = async () => ({ events: history, next_page_token: null });
			gateway.getLocalTools = vi.fn(async () => {
				throw Error("普通 Agent 不需要本机工具权限");
			});
			gateway.respondToolApproval = vi.fn(async () => ({ event_ids: ["result"] }));
			const admitted: string[] = [];
			const service = new ToolApprovalService(
				gateway,
				new SessionHistoryService(gateway),
				buffers,
				async (_id, _decision, send, verify, event) => {
					await verify?.();
					if (event) admitted.push(event);
					return send();
				},
			);
			const allow = { batch_id: "b", call_id: "call", result: "allow" } as const;
			buffers.replace("s", history);
			await service.respond("s", allow);
			await expect(service.respond("s", allow)).rejects.toMatchObject({ code: "conflict" });
			buffers.append("s", {
				...message("读取文件"),
				role: "user",
				event_id: "b",
				metadata: { kit_delivery: "next_turn", ma_delivery: "pending" },
			});
			const start = history.length;
			history.push(
				{ event_id: "end", type: "session_status", metadata: { status: "idle", stop_reason: "end_turn" } },
				...round("b"),
			);
			buffers.seed("s", history.slice(start));
			await expect(service.respond("s", { ...allow, request_event_id: "request-a" })).rejects.toMatchObject({
				code: "conflict",
			});
			await service.respond("s", { ...allow, request_event_id: "request-b" });
			expect(gateway.getLocalTools).not.toHaveBeenCalled();
			expect(gateway.respondToolApproval).toHaveBeenCalledTimes(2);
			expect(admitted).toEqual(["request-a", "request-b"]);
		},
	);

	it.each(["promoted", "promoted-after", "late"])(
		"排队转引导或迟到回显后只允许核实过的只读审批（%s）",
		async (mode) => {
			const gateway = createMockGateway();
			const buffers = createEventBufferRegistry();
			const original: SessionEvent = { ...message("原轮"), role: "user" };
			const queued: SessionEvent = {
				...message("读取"),
				role: "user",
				event_id: "queued",
				metadata: { kit_delivery: "next_turn", ma_delivery: "delivered", event_status: "completed" },
			};
			const events = [original];
			if (mode === "late") events.push({ event_id: "end", type: "session_status", metadata: { status: "idle" } });
			events.push(status(null, "run"));
			const approval = read("read");
			events.push(...(mode === "promoted" ? [queued, approval] : [approval, queued]), status("b", "wait"));
			gateway.listEvents = async () => ({ events, next_page_token: null });
			gateway.respondToolApproval = vi.fn(async () => ({ event_ids: ["result"] }));
			const service = new ToolApprovalService(gateway, new SessionHistoryService(gateway), buffers);
			const allow = { batch_id: "b", call_id: "call", result: "allow", request_event_id: "read" } as const;
			buffers.replace(
				"s",
				events.map((event) => (event === queued ? { ...event, event_id: "different" } : event)),
			);
			await expect(service.respond("s", allow)).rejects.toMatchObject({ code: "forbidden" });
			buffers.replace("s", events);
			await expect(service.respond("s", allow)).resolves.toEqual({ event_ids: ["result"] });
			events[events.indexOf(approval)] = request("b");
			buffers.replace("s", events);
			await expect(service.respond("s", { ...allow, request_event_id: "request-b" })).rejects.toMatchObject({
				code: "forbidden",
			});
			expect(gateway.respondToolApproval).toHaveBeenCalledOnce();
		},
	);

	it("普通请求在最终核验前被同名新请求替换，旧确认不能提交", async () => {
		const gateway = createMockGateway();
		const buffers = createEventBufferRegistry();
		const original = request("b");
		const history = [original, status("b")];
		buffers.replace("s", history);
		gateway.listEvents = async () => ({ events: history, next_page_token: null });
		gateway.respondToolApproval = vi.fn(async () => ({ event_ids: ["bad"] }));
		const service = new ToolApprovalService(gateway, new SessionHistoryService(gateway), buffers);
		const authorize = vi
			.fn(async () => {})
			.mockResolvedValueOnce(undefined)
			.mockImplementationOnce(async () => {
				history.push(
					{ event_id: "end", type: "session_status", metadata: { status: "idle", stop_reason: "end_turn" } },
					status(null, "start"),
					{ ...original, event_id: "new-request" },
					status("b", "new-status"),
				);
			});
		await expect(
			service.respond("s", { batch_id: "b", call_id: "call", result: "allow" }, authorize),
		).rejects.toMatchObject({ code: "conflict" });
		expect(gateway.respondToolApproval).not.toHaveBeenCalled();
	});

	it.each(["跨轮", "同轮", "审批恢复", "时间倒退", "状态内容冲突", "当前实时冲突"])(
		"历史保留两个同 ID running 时，仅在可证实时间顺序和主轮终态时使用最新快照（%s）",
		async (mode) => {
			const gateway = createMockGateway();
			const buffers = createEventBufferRegistry();
			const a: SessionEvent = { ...status(null), created_at: "2026-11-01T10:00:00Z" };
			const b: SessionEvent = {
				...status(null),
				created_at: mode === "时间倒退" ? "2026-11-01T09:59:00Z" : "2026-11-01T10:01:00Z",
			};
			if (mode === "状态内容冲突") b.metadata = { ...b.metadata, tool: "different" };
			const boundary: SessionEvent =
				mode === "审批恢复"
					? status("wait", "end")
					: {
							event_id: "end",
							type: "session_status",
							metadata: { status: "idle", stop_reason: "end_turn" },
						};
			const events = mode === "同轮" ? [a, b] : [a, boundary, b];
			gateway.listEvents = async () => ({ events, next_page_token: null });
			buffers.seed("s", events);
			if (mode === "当前实时冲突") buffers.append("s", status("wait"));
			const snapshot = new SessionHistoryService(gateway).readApprovalSnapshot("s", buffers);
			if (mode !== "跨轮") {
				await expect(snapshot).rejects.toMatchObject({ code: "provider_error" });
				return;
			}
			expect(await snapshot).toMatchObject({ latestStatus: b, approvals: { requires_action: false }, events });
		},
	);

	const end: SessionEvent = {
		event_id: "end",
		type: "session_status",
		metadata: { status: "idle", stop_reason: "end_turn" },
		created_at: "2026-11-01T10:00:00Z",
	};
	const run = { ...status(null, "run"), created_at: end.created_at };
	const next = { ...end, created_at: "2026-11-01T10:01:00Z" };

	it("两次同 ID 终态之间有独立运行时，保留历史和当前线程的待办，不继承旧决定", async () => {
		const gateway = createMockGateway();
		const buffers = createEventBufferRegistry();
		const events: SessionEvent[] = [
			request("b"),
			{
				event_id: "denied",
				type: "tool_approval_response",
				content: [{ type: "data", data: { batch_id: "b", call_id: "call", result: "deny" } }],
			},
			end,
			run,
			next,
			{ ...run, created_at: next.created_at },
			{ ...request("b"), event_id: "current", metadata: { session_thread_id: "sthr_current" } },
			status("b", "waiting"),
		];
		gateway.listEvents = async () => ({ events, next_page_token: null });
		buffers.seed("s", events);
		const history = new SessionHistoryService(gateway);
		const snapshot = await history.readApprovalSnapshot("s", buffers);
		expect(snapshot.events).toEqual(events);
		expect(snapshot.approvals.requests).toMatchObject([
			{ request_event_id: "current", session_thread_id: "sthr_current", actionable: true, status: "pending" },
		]);
	});

	it.each([
		["无运行", [end, next]],
		[
			"子线程运行",
			[end, { ...run, type: "thread_status", metadata: { thread_id: "sthr_child", status: "running" } }, next],
		],
		["审批恢复", [end, status("b", "wait"), run, next]],
		["审批请求", [end, run, request("b"), next]],
		["重新调度", [end, { ...run, event_id: "pause", metadata: { status: "rescheduling" } }, run, next]],
		["运行缺少身份", [end, { ...run, event_id: undefined }, next]],
		["运行缺少时间", [end, status(null, "run"), next]],
		["运行时间越界", [end, { ...run, created_at: "2026-11-01T10:02:00Z" }, next]],
		["当前运行早于前轮终态", [end, run, next, { ...run, created_at: "2026-11-01T10:00:30Z" }]],
		["终态时间倒退", [next, run, end]],
		["终态内容冲突", [end, run, { ...next, metadata: { status: "idle", stop_reason: "interrupted" } }]],
		["实时审批冲突", [end, run, next]],
	] satisfies [string, SessionEvent[]][])("同 ID 终态无法核实时拒绝审批刷新（%s）", async (mode, events) => {
		const gateway = createMockGateway();
		const buffers = createEventBufferRegistry();
		gateway.listEvents = async () => ({ events, next_page_token: null });
		buffers.seed("s", events);
		if (mode === "实时审批冲突") buffers.append("s", status("b", "end"));
		await expect(new SessionHistoryService(gateway).readApprovalSnapshot("s", buffers)).rejects.toMatchObject({
			code: "provider_error",
		});
	});

	it("刷新保留查询前已知的同 ID 状态更新顺序，当前审批仍可提交", async () => {
		const gateway = createMockGateway();
		const buffers = createEventBufferRegistry();
		buffers.seed("s", [request("current"), status(null, "early"), status(null, "later")]);
		buffers.append("s", status("current", "early"));
		gateway.listEvents = async () => ({ events: buffers.get("s")!.events, next_page_token: null });
		gateway.respondToolApproval = vi.fn(async () => ({ event_ids: ["accepted"] }));
		const approvals = new ToolApprovalService(gateway, new SessionHistoryService(gateway), buffers);
		expect(await approvals.list("s")).toMatchObject({ requires_action: true, batch_id: "current" });
		await expect(approvals.respond("s", { batch_id: "current", call_id: "call", result: "allow" })).resolves.toEqual({
			event_ids: ["accepted"],
		});
		expect(gateway.respondToolApproval).toHaveBeenCalledOnce();
	});

	it("历史中新状态解除审批时不沿用缓存待办，过期提交被拒绝", async () => {
		const gateway = createMockGateway();
		const buffers = createEventBufferRegistry();
		const before = [request("old"), status("old")];
		buffers.seed("s", before);
		gateway.listEvents = async () => ({ events: [...before, status(null, "new-running")], next_page_token: null });
		gateway.respondToolApproval = vi.fn(async () => ({ event_ids: ["unexpected"] }));
		const approvals = new ToolApprovalService(gateway, new SessionHistoryService(gateway), buffers);
		expect(await approvals.list("s")).toMatchObject({ requires_action: false, requests: [] });
		await expect(approvals.respond("s", { batch_id: "old", call_id: "call", result: "allow" })).rejects.toMatchObject({
			code: "conflict",
		});
		expect(gateway.respondToolApproval).not.toHaveBeenCalled();
	});

	it("历史的新批次仍可刷新并合法提交，不被缓存旧批次阻止", async () => {
		const gateway = createMockGateway();
		const buffers = createEventBufferRegistry();
		const before = [request("old"), status("old")];
		buffers.seed("s", before);
		gateway.listEvents = async () => ({
			events: [...before, request("new"), status("new", "new-status")],
			next_page_token: null,
		});
		gateway.respondToolApproval = vi.fn(async () => ({ event_ids: ["accepted"] }));
		const approvals = new ToolApprovalService(gateway, new SessionHistoryService(gateway), buffers);
		expect(await approvals.list("s")).toMatchObject({ requires_action: true, batch_id: "new" });
		await expect(approvals.respond("s", { batch_id: "new", call_id: "call", result: "deny" })).resolves.toEqual({
			event_ids: ["accepted"],
		});
		expect(gateway.respondToolApproval).toHaveBeenCalledOnce();
	});

	it.each(["冲突状态", "缺失请求", "缺失状态"])("历史%s 无法确认当前待办时拒绝刷新和提交", async (scenario) => {
		const gateway = createMockGateway();
		const buffers = createEventBufferRegistry();
		buffers.seed("s", [request("old"), status("old")]);
		gateway.listEvents = async () => ({
			events:
				scenario === "缺失请求"
					? [status("old")]
					: scenario === "缺失状态"
						? [request("old")]
						: [request("old"), status(null)],
			next_page_token: null,
		});
		gateway.respondToolApproval = vi.fn(async () => ({ event_ids: ["unexpected"] }));
		const approvals = new ToolApprovalService(gateway, new SessionHistoryService(gateway), buffers);
		await expect(approvals.list("s")).rejects.toMatchObject({ code: "provider_error", retryable: false });
		await expect(approvals.respond("s", { batch_id: "old", call_id: "call", result: "allow" })).rejects.toMatchObject({
			code: "provider_error",
		});
		expect(gateway.respondToolApproval).not.toHaveBeenCalled();
	});

	it("查询历史期间同 ID 主状态清除审批，旧历史不能使其复活或覆盖新正文", async () => {
		const { gateway, buffers, reading, finish, approvals } = setup();
		const submitted = approvals.respond("s", { batch_id: "old", call_id: "call", result: "allow" });
		const rejected = expect(submitted).rejects.toMatchObject({ code: "conflict" });
		await reading.promise;
		buffers.append("s", status(null));
		buffers.append("s", message("新正文"));
		finish.resolve();
		await rejected;
		expect(gateway.respondToolApproval).not.toHaveBeenCalled();
		expect(deriveApprovalState(buffers.get("s")!.events, buffers.get("s")!.latestStatus).requires_action).toBe(false);
		expect(buffers.get("s")!.events.find((event) => event.event_id === "message")?.content).toEqual([
			{ type: "text", text: "新正文" },
		]);
	});

	it("历史请求期间换批次，刷新只返回新批次且不向订阅者再次发布旧状态", async () => {
		const { buffers, reading, finish, approvals } = setup();
		const result = approvals.list("s");
		await reading.promise;
		buffers.append("s", request("new"));
		buffers.append("s", status("new", "new-status"));
		const seen: SessionEvent[] = [];
		const unsubscribe = buffers.subscribe("s", (change) => {
			if (change) seen.push(change.event);
		});
		finish.resolve();
		expect(await result).toMatchObject({
			requires_action: true,
			batch_id: "new",
			requests: [{ batch_id: "new", actionable: true }],
		});
		expect(buffers.get("s")!.latestStatus?.event_id).toBe("new-status");
		expect(seen).toEqual([]);
		unsubscribe();
	});
});
