import { composeWriteTarget, type SessionEvent, type WriteTarget } from "@openagentkit/sdk/protocol";
import { expect, it, vi } from "vitest";
import type { GatewayLocalTools, GatewaySendInput } from "../src/gateway/types.ts";
import { localToolSession } from "./helpers/local-tool-session.ts";

const localText = "把本机项目 src 下面的 TODO 按文件归类，保存到这里的 TODO.md。";
const cloudText = "读取本机 notes.md，导出到云端 /mnt/session/outputs/report.md。";
const local = { location: "local", path: "TODO.md", source: "inferred" } as const;
const cloud = { location: "cloud", path: "/mnt/session/outputs/report.md", source: "inferred" } as const;
const catalog = (...names: string[]) =>
	JSON.stringify({
		tools: names.map((name) => ({ name, type: "function", description: "文件", parameters: { type: "object" } })),
	});
const action = (event_id: string, data: Record<string, unknown>, output = false): SessionEvent => ({
	event_id,
	type: output ? "function_call_output" : "function_call",
	role: output ? "tool" : "assistant",
	content: [{ type: "data", data }],
});

/** 保留真实发送、权限、成员账本和两次准入核验，只控制 Provider 回显和待办。 */
async function setup(member = false) {
	const { services, id } = await localToolSession(member);
	const { sessions, gateway, buffers } = services;
	const events: SessionEvent[] = [];
	const policy: GatewayLocalTools = {
		mode: "preset",
		status: "idle",
		requiresAction: false,
		pendingIds: [],
		writeProtection: "approval",
	};
	const detail = vi.fn(async () => structuredClone(policy));
	const history = vi.fn(async () => ({ events: structuredClone(events), next_page_token: null }));
	const send = vi.fn(async (_id: string, input: GatewaySendInput) => {
		events.push({ event_id: "turn", type: "message", role: "user", content: [{ type: "text", text: input.text }] });
		return { event_ids: ["turn"] };
	});
	const post = vi.fn(async () => ({ event_ids: ["result"] }));
	gateway.getLocalTools = detail;
	gateway.listEvents = history;
	gateway.sendMessage = send;
	gateway.sendFunctionOutput = post;
	const message = (text: string, writeTarget?: WriteTarget) => sessions.send(id, { text, writeTarget });
	const pending = (name: string, path = "TODO.md", direct = true) => {
		policy.requiresAction = true;
		policy.pendingIds = ["local"];
		if (name === "kit_local_catalog") events.push(action("req", { call_id: "local", name, arguments: {} }));
		else if (direct && name !== "kit_local_mcp_test")
			events.push(action("req", { call_id: "local", name, arguments: { path } }));
		else
			events.push(
				action("catalog", { name: "kit_local_catalog", arguments: {}, call_id: "catalog" }),
				action("catalog-done", { call_id: "catalog", output: catalog(name) }, true),
				action("req", { call_id: "local", name: "kit_local_call", arguments: { name, arguments: { path } } }),
			);
		events.push({
			event_id: "pending",
			type: "session_status",
			metadata: { status: "idle", stop_reason: { type: "requires_action", pending_function_call_ids: ["local"] } },
		});
		buffers.seed(id, events);
	};
	const submit = (output = "ok", is_error = false) =>
		sessions.submitLocalToolOutput(id, { request_event_id: "req", call_id: "local", output, is_error }, async () => {});
	return {
		services,
		id,
		policy,
		detail,
		history,
		send,
		post,
		events,
		message,
		pending,
		submit,
		closeStream: () => sessions.closeStreams(),
		list: () => sessions.localTools(id),
	};
}

it.each([true, false])("直接引导保留原轮授权并按原受理 ID 派发（成员 %s）", async (member) => {
	const f = await setup(member);
	await f.message(localText, local);
	f.send.mockImplementationOnce(async () => {
		f.events.push({
			type: "message",
			event_id: "hint",
			role: "user",
			metadata: { kit_delivery: "steer", event_status: "completed" },
			content: [{ type: "text", text: "仅第一章" }],
		});
		return { event_ids: ["hint"] };
	});
	const input = { delivery: "steer", text: "仅第一章", clientMessageId: "hint-id" } as const;
	await f.services.sessions.send(f.id, input);
	if (member) {
		await expect(f.services.sessions.send(f.id, input)).resolves.toEqual({ event_ids: ["hint"] });
		await expect(f.services.sessions.send(f.id, { ...input, delivery: undefined })).rejects.toMatchObject({
			code: "conflict",
		});
	}
	expect(f.send).toHaveBeenCalledTimes(2);
	f.pending("kit_local_write");
	expect(await f.list()).toMatchObject({
		turn_event_id: "turn",
		write_target: local,
		pending: [{ name: "kit_local_write" }],
	});
});

it.each(["pending", "canceled"])("排队项为 %s 时仍能核对原主轮的本机读取", async (ma_delivery) => {
	const f = await setup(true);
	await f.message("请读取 notes.md");
	f.events.push({
		type: "message",
		event_id: "queued",
		role: "user",
		metadata: { kit_delivery: "next_turn", ma_delivery, event_status: "completed" },
		content: [{ type: "text", text: "下一项" }],
	});
	f.pending("kit_local_read", "notes.md");
	expect(await f.list()).toMatchObject({ turn_event_id: "turn", pending: [{ name: "kit_local_read" }] });
	expect(f.post).not.toHaveBeenCalled();
});

it.each(["request", "running", "new_turn", "unknown"])(
	"保留 next_turn 的补充只在有同轮证据时恢复读取（%s）",
	async (evidence) => {
		const f = await setup(true);
		await f.message("读取 notes.md");
		if (evidence === "request") f.pending("kit_local_read", "notes.md");
		if (evidence === "running")
			f.events.push({ event_id: "active", type: "session_status", metadata: { status: "running" } });
		if (evidence === "new_turn")
			f.events.push({ event_id: "end", type: "session_status", metadata: { status: "idle" } });
		f.events.push({
			type: "message",
			event_id: "queued",
			role: "user",
			metadata: { kit_delivery: "next_turn", event_status: "completed" },
			content: [{ type: "text", text: "只读前两行" }],
		});
		if (evidence !== "request") f.pending("kit_local_read", "notes.md");
		if (evidence === "unknown" || evidence === "new_turn") {
			expect(await f.list()).toMatchObject({ pending: [], turn_unconfirmed: true });
			expect(f.post).not.toHaveBeenCalled();
		} else {
			expect(await f.list()).toMatchObject({ turn_event_id: "turn", pending: [{ name: "kit_local_read" }] });
			await f.submit();
			expect(f.post).toHaveBeenCalledOnce();
		}
	},
);

it("新轮 running 已到、用户回显仍在等待时，不将新轮读取派给上一轮的绑定", async () => {
	const f = await setup(true);
	await f.message("读取 notes.md");
	f.events.push(
		{ event_id: "end", type: "session_status", metadata: { status: "idle" } },
		{
			event_id: "next",
			type: "message",
			role: "user",
			metadata: { kit_delivery: "next_turn", ma_delivery: "pending" },
		},
		{ event_id: "start", type: "session_status", metadata: { status: "running" } },
	);
	f.pending("kit_local_read", "notes.md");
	expect(await f.list()).toMatchObject({ pending: [], turn_unconfirmed: true });
	await expect(f.submit()).rejects.toMatchObject({ code: "conflict" });
	expect(f.post).not.toHaveBeenCalled();
});

it("排队转引导落在原写请求后也不会放宽写入授权", async () => {
	const f = await setup(true);
	await f.message(localText, local);
	f.pending("kit_local_write");
	f.events.push({
		event_id: "queued",
		type: "message",
		role: "user",
		metadata: { kit_delivery: "next_turn" },
		content: [{ type: "text", text: "补充" }],
	});
	expect(await f.list()).toMatchObject({ pending: [], turn_unconfirmed: true });
	await expect(f.submit()).rejects.toMatchObject({ code: "conflict" });
	expect(f.post).not.toHaveBeenCalled();
});

it("新排队轮只有澄清请求时不提示本机授权变化", async () => {
	const f = await setup(true);
	await f.message("读取 notes.md");
	f.events.push(
		{ event_id: "end", type: "session_status", metadata: { status: "idle" } },
		{ event_id: "next", type: "message", role: "user", metadata: { kit_delivery: "next_turn" } },
	);
	f.pending("kit_ask_user");
	const result = await f.list();
	expect(result.pending).toEqual([]);
	expect(result.turn_unconfirmed).toBeUndefined();
});

it.each(["next_turn", "steer"])("归属不明的 %s 历史消息不能继承本机权限", async (delivery) => {
	const f = await setup();
	await f.message(localText, local);
	if (delivery === "steer") f.events.push({ event_id: "end", type: "session_status", metadata: { status: "idle" } });
	f.events.push({
		type: "message",
		event_id: "queued",
		role: "user",
		metadata: { kit_delivery: delivery, event_status: "completed" },
		content: [{ type: "text", text: "下一项" }],
	});
	f.pending("kit_local_write");
	expect(await f.list()).toMatchObject({ pending: [], turn_unconfirmed: true });
	expect(f.post).not.toHaveBeenCalled();
});

it("只派发已核验版本的主线程独立工具，旧版忽略同名待办", async () => {
	const f = await setup(true);
	await f.message(cloudText, cloud);
	f.pending("kit_local_read", "notes.md");
	f.policy.mode = "unsupported";
	expect((await f.list()).pending).toEqual([]);
	f.policy.mode = "preset";
	expect(await f.list()).toMatchObject({
		turn_event_id: "turn",
		write_target: cloud,
		pending: [{ name: "kit_local_read", arguments: { path: "notes.md" } }],
	});
	const request = f.events.find((e) => e.event_id === "req")!;
	request.metadata = { thread_id: "thrd_other" };
	f.services.buffers.replace(f.id, f.events);
	expect((await f.list()).pending).toEqual([]);
});

it.each([
	["kit_local_write", "other.md"],
	["kit_local_shell", "TODO.md"],
] as const)("保护轮不接受 %s 越权成功回填", async (name, path) => {
	const f = await setup();
	await f.message(localText, local);
	expect(f.send.mock.calls[0]?.[1].text).toBe(composeWriteTarget(localText, local));
	f.pending(name, path);
	await expect(f.submit()).rejects.toMatchObject({ code: "forbidden" });
	await f.submit("未授权", true);
	expect(f.post).toHaveBeenCalledOnce();
});

it("清单与包装入口不能再转发同名独立工具", async () => {
	for (const name of ["kit_local_catalog", "kit_local_read"]) {
		const f = await setup();

		await f.message(localText, local);
		f.pending(name, "TODO.md", false);
		await expect(f.submit(catalog("kit_local_read"))).rejects.toMatchObject({ code: "forbidden" });
		expect(f.post).not.toHaveBeenCalled();
	}
});

it("自动目标必须与原文一致，缺少目标、换端、改名和需要选择的请求都不能发送", async () => {
	const f = await setup();
	for (const [text, target] of [
		[localText, cloud],
		[localText, { ...local, path: "OTHER.md" }],
		[localText, { location: "local", source: "inferred" }],
		["你好", local],
		["把 notes.md 改成今天的日期。", { location: "confirm", source: "inferred" }],
	] as const)
		await expect(f.message(text, target)).rejects.toMatchObject({ code: "invalid_request" });
	expect(f.detail).not.toHaveBeenCalled();
	expect(f.send).not.toHaveBeenCalled();
});

it("不支持保护的 Agent 不降级发送；未启用自动保护的普通原文不额外探测能力", async () => {
	const f = await setup();
	f.policy.writeProtection = undefined;
	await expect(f.message(localText, local)).rejects.toMatchObject({ code: "invalid_request" });
	f.policy.writeProtection = "read_only";
	await expect(f.message(cloudText, cloud)).rejects.toMatchObject({ code: "invalid_request" });
	f.detail.mockClear();
	await f.message(localText);
	expect(f.detail).not.toHaveBeenCalled();
	expect(f.send).toHaveBeenCalledOnce();
	expect(f.send.mock.calls[0]?.[1].text).toBe(localText);
});

it("手选目标优先，不会被原文推断反向覆盖", async () => {
	const f = await setup();
	const explicit = { location: "cloud", path: cloud.path } as const;
	await f.message(localText, explicit);
	expect(f.send.mock.calls[0]?.[1].text).toBe(composeWriteTarget(localText, explicit));
});

it.each([
	["本机目标", localText, local, "kit_local_write", "TODO.md"],
	["读本机交付云端", cloudText, cloud, "kit_local_read", "notes.md"],
] as const)("%s 通过成员首发账本和历史恢复，回填复用原有读取次数", async (_, text, target, name, path) => {
	const f = await setup(true);
	await f.message(text, target);
	f.pending(name, path);
	await f.closeStream();
	expect(await f.list()).toMatchObject({
		write_target: target,
		turn_event_id: "turn",
		pending: [{ call_id: "local" }],
	});
	f.detail.mockClear();
	await f.submit();
	expect(f.post).toHaveBeenCalledOnce();
	// 匹配 + 准入前后各一次复核，每次沿用现有两次详情，没有额外 Provider 探测。
	expect(f.detail).toHaveBeenCalledTimes(6);
});

it.each([
	[localText, local, "kit_local_write", "wrong.md"],
	[localText, local, "kit_local_mcp_test", "TODO.md"],
	[cloudText, cloud, "kit_local_edit", "notes.md"],
	["只读取本机 notes.md，不要写入。", { location: "none", source: "inferred" }, "kit_local_write", "notes.md"],
] as const)("保护轮拒绝错误的 %s %j %s 成功回执，允许原调用报告失败", async (text, target, name, path) => {
	const f = await setup();
	await f.message(text, target);
	f.pending(name, path);
	await expect(f.submit()).rejects.toMatchObject({ code: "forbidden" });
	expect(f.post).not.toHaveBeenCalled();
	await f.submit("未执行", true);
	expect(f.post).toHaveBeenCalledOnce();
});

it("未选择目标的同一条普通消息仍可使用原有非文件工具", async () => {
	const f = await setup();
	f.policy.writeProtection = undefined;
	await f.message(localText);
	f.pending("kit_local_mcp_test");
	expect(await f.list()).not.toHaveProperty("write_target");
	await f.submit();
	expect(f.post).toHaveBeenCalledOnce();
});

it("云写目标的扩展清单必须为空，历史短暂丢失首行时仅重查后提交一次", async () => {
	const f = await setup(true);
	await f.message(cloudText, cloud);
	f.pending("kit_local_catalog");
	await expect(f.submit(catalog("kit_local_write"))).rejects.toMatchObject({ code: "forbidden" });
	const lagging = structuredClone(f.events);
	lagging[0]!.content = [{ type: "text", text: cloudText }];
	f.history.mockResolvedValueOnce({ events: lagging, next_page_token: null });
	await f.submit(JSON.stringify({ tools: [] }));
	expect(f.post).toHaveBeenCalledOnce();
});

it("跨端汇总仍可在指定云端路径经人工审批交付", async () => {
	const f = await setup(true);
	const { sessions, gateway, buffers } = f.services;
	await f.message(cloudText, cloud);
	f.pending("kit_local_read", "notes.md");
	await f.submit("本机的多条项目记录");
	f.events.push(action("result", { call_id: "local", output: "本机的多条项目记录" }, true));
	f.policy.pendingIds = [];
	const post = vi.fn(async () => ({ event_ids: ["approved"] }));
	gateway.respondToolApproval = post;
	const decision = { batch_id: "batch", call_id: "save" } as const;
	f.events.push(
		{
			...action("approval", {
				...decision,
				tool_type: "builtin",
				name: "write",
				arguments: { file_path: cloud.path, content: "整理后的内容" },
			}),
			type: "tool_approval_request",
		},
		{
			event_id: "approval-pending",
			type: "session_status",
			metadata: {
				status: "idle",
				stop_reason: { type: "requires_action", pending_batch_id: "batch", pending_call_ids: ["save"] },
			},
		},
	);
	buffers.replace(f.id, f.events);
	expect((await sessions.toolApprovals(f.id)).requests[0]).toMatchObject({ write_blocked: false });
	await sessions.respondToolApproval(f.id, { ...decision, result: "allow" });
	expect(post).toHaveBeenCalledOnce();
});
