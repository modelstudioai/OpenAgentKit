import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { composeWriteTarget, type SessionEvent } from "@openagentkit/sdk/protocol";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMockGateway } from "../src/module/gateways.ts";
import { SessionHistoryService } from "../src/service/shared/session/session-history.ts";
import { ToolApprovalService } from "../src/service/shared/session/tool-approvals.ts";
import { WriteApprovalProof } from "../src/service/shared/session/write-approval-proof.ts";
import { migrateSqliteSchema } from "../src/store/db.ts";
import { createSqliteDatabase } from "../src/store/sqlite.ts";
import { createEventBufferRegistry } from "../src/utils/event-buffer.ts";
import { testConfig } from "./helpers/config.ts";
import { createKitServices } from "./helpers/services.ts";
import { seedUsageMember } from "./helpers/usage-member.ts";

const target = { location: "cloud", path: "/mnt/session/outputs/note.md" } as const;
const text = composeWriteTarget("保存", target);
const user = (content = text, event_id = "turn"): SessionEvent => ({
	event_id,
	type: "message",
	role: "user",
	content: [{ type: "text", text: content }],
});
const request: SessionEvent = {
	event_id: "write",
	type: "tool_approval_request",
	role: "assistant",
	content: [
		{
			type: "data",
			data: {
				batch_id: "batch",
				call_id: "call",
				name: "write",
				tool_type: "builtin",
				arguments: { file_path: target.path, content: "保存内容" },
			},
		},
	],
};
const status: SessionEvent = {
	event_id: "pending",
	type: "session_status",
	metadata: {
		status: "idle",
		stop_reason: { type: "requires_action", pending_batch_id: "batch", pending_call_ids: ["call"] },
	},
};
const decision = { batch_id: "batch", call_id: "call", result: "allow" } as const;

function setup(proof = new WriteApprovalProof(), id = "s") {
	const gateway = createMockGateway();
	const buffers = createEventBufferRegistry();
	const history = [user(), request, status];
	buffers.seed(id, history);
	gateway.listEvents = async () => ({ events: history, next_page_token: null });
	const policy = vi.fn(async () => ({
		status: "idle",
		mode: "preset" as const,
		writeProtection: "approval" as const,
		requiresAction: true,
		pendingIds: [] as string[],
	}));
	gateway.getLocalTools = policy;
	const post = vi.fn(async () => ({ event_ids: ["response"] }));
	gateway.respondToolApproval = post;
	const approvals = new ToolApprovalService(gateway, new SessionHistoryService(gateway), buffers, undefined, proof);
	const allow = () => approvals.respond(id, decision);
	const deny = () => approvals.respond(id, { ...decision, result: "deny" });
	const acknowledge = (ids = ["turn"]) => proof.send(id, text, true, async () => ({ event_ids: ids }));
	return { history, buffers, proof, post, policy, allow, deny, acknowledge, list: () => approvals.list(id) };
}

it.each(["主消息未到", "同 ID 内容为空", "两侧首行同时丢失", "同文不同轮", "主线程中断"])(
	"%s，写入不能获准，仍可拒绝",
	async (scenario) => {
		const f = setup();
		await f.acknowledge();
		if (scenario === "主消息未到") f.history.shift();
		else if (scenario === "同 ID 内容为空") f.history[0] = { ...user(), content: [] };
		else {
			if (scenario === "两侧首行同时丢失") f.history[0] = user("保存");
			if (scenario === "同文不同轮") f.history[0] = user(text, "other");
			if (scenario === "主线程中断") f.history.push({ event_id: "stop", type: "interrupt" });
			f.buffers.replace("s", f.history);
		}
		expect((await f.list()).requests[0]).toMatchObject({ write_blocked: true, actionable: true });
		await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
		expect(f.post).not.toHaveBeenCalled();
		await f.deny();
		expect(f.post).toHaveBeenCalledOnce();
	},
);

it.each(["kit_local_call", "kit_ask_user"])("实时 %s 尚未进入历史，原云写请求不能获准", async (name) => {
	const f = setup();
	await f.acknowledge();
	const call: SessionEvent = {
		type: "function_call",
		event_id: "other",
		role: "assistant",
		content: [{ type: "data", data: { call_id: "other", name, arguments: { name: "kit_local_write" } } }],
	};
	f.buffers.append("s", call);
	await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
	f.history.push(call);
	await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
	expect(f.post).not.toHaveBeenCalled();
});

function localPair(name: string, call_id: string, is_error: boolean, output = "保存内容"): SessionEvent[] {
	const args = { path: name === "kit_local_list" ? "." : "notes.md" };
	return [
		{
			type: "function_call",
			role: "assistant",
			event_id: call_id,
			content: [{ type: "data", data: { call_id, name, arguments: JSON.stringify(args) } }],
		},
		{
			type: "function_call_output",
			role: "tool",
			event_id: `${call_id}-result`,
			is_error,
			content: [{ type: "data", data: { call_id, output: is_error ? "本地工具参数无效。" : output } }],
		},
	];
}

const dynamicThread = "thrd_01abcdef012345678901234567";
const foreignThread = "thrd_02abcdef012345678901234567";
const onThread = (thread_id: string) => ({ thread_id, session_thread_id: thread_id });

it.each([
	["动态主线程", dynamicThread, onThread(dynamicThread), true, dynamicThread, dynamicThread],
	["其他主线程", foreignThread, onThread(foreignThread), false, dynamicThread, dynamicThread],
	["回执丢失动态线程", dynamicThread, {}, false, dynamicThread, dynamicThread],
	["用户丢失动态线程", dynamicThread, onThread(dynamicThread), false, undefined, dynamicThread],
	["审批主线程变化", dynamicThread, onThread(dynamicThread), false, dynamicThread, foreignThread],
	[
		"动态主线程回执冲突",
		dynamicThread,
		{ thread_id: dynamicThread, session_thread_id: foreignThread },
		false,
		dynamicThread,
		dynamicThread,
	],
	["主线程请求和回执均显式", "thrd_main", { thread_id: "thrd_main" }, true],
	["主线程回执省略", "thrd_main", {}, true],
	["主线程请求省略", undefined, { session_thread_id: "thrd_main" }, true],
	["陌生线程回执", undefined, { thread_id: "not_a_thread" }, false],
	["冲突线程回执", "thrd_main", { thread_id: "thrd_main", session_thread_id: "sthr_other" }, false],
	["子线程回执", "thrd_main", { thread_id: "sthr_other" }, false],
] as const)("原样导出仅合并已知主线程别名（%s）", async (_scenario, thread, outputMeta, allowed, owner?, approval?) => {
	const f = setup();
	const prompt = composeWriteTarget("读取本机 notes.md，原样复制到云端 /mnt/session/outputs/note.md。", target);
	f.history[0] = { ...user(prompt), metadata: owner ? onThread(owner) : {} };
	f.history[1] = { ...request, metadata: approval ? onThread(approval) : {} };
	await f.proof.send("s", prompt, true, async () => ({ event_ids: ["turn"] }));
	for (const call_id of ["read", "read-again"]) {
		const pair = localPair("kit_local_read", call_id, false);
		f.history.splice(
			-2,
			0,
			...pair.map((event) => ({
				...event,
				metadata: event.type === "function_call_output" ? outputMeta : thread ? onThread(thread) : {},
			})),
		);
		const identity = { request_event_id: call_id, call_id, session_thread_id: thread };
		const output = "保存内容";
		f.proof.acceptedRead(
			"s",
			"turn",
			{ ...identity, name: "kit_local_read", arguments: { path: "notes.md" } },
			{ ...identity, is_error: false, output, read_proof: { complete: true, bytes: Buffer.byteLength(output) } },
			[`${call_id}-result`],
		);
	}
	f.buffers.replace("s", f.history);
	expect((await f.list()).requests[0]?.write_blocked).toBe(!allowed);
	if (allowed) await f.allow();
	else await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
	expect(f.post).toHaveBeenCalledTimes(Number(allowed));
});

it.each(["相同原文", "源文件改变", "旧轮次证明", "其他线程", "审批后回执变化"])(
	"严格复制在重复读取和辅助检索失败后仍须复核原文（%s）",
	async (scenario) => {
		const f = setup();
		const prompt = composeWriteTarget("读取本机 notes.md，原样复制到云端 /mnt/session/outputs/note.md。", target);
		f.history[0] = user(prompt);
		await f.proof.send("s", prompt, true, async () => ({ event_ids: ["turn"] }));
		for (const call_id of ["first", "second"]) {
			const output = scenario === "源文件改变" && call_id === "first" ? "之前版本" : "保存内容";
			const pair = localPair("kit_local_read", call_id, false, output);
			const session_thread_id = scenario === "其他线程" ? "sthr_other" : undefined;
			for (const event of pair) event.metadata = { session_thread_id };
			const identity = { call_id, request_event_id: call_id, session_thread_id };
			f.history.splice(-2, 0, ...pair);
			f.proof.acceptedRead(
				"s",
				scenario === "旧轮次证明" ? "old" : "turn",
				{ ...identity, name: "kit_local_read", arguments: { path: "notes.md" } },
				{ ...identity, is_error: false, output, read_proof: { complete: true, bytes: Buffer.byteLength(output) } },
				[`${call_id}-result`],
			);
		}
		if (scenario !== "其他线程") f.history.splice(-2, 0, ...localPair("kit_local_list", "list", true));
		f.buffers.replace("s", f.history);
		if (scenario === "相同原文") {
			await f.allow();
			expect(f.post).toHaveBeenCalledOnce();
			return;
		}
		if (scenario === "审批后回执变化") {
			expect((await f.list()).requests[0]?.write_blocked).toBe(false);
			f.history.splice(1, 2, ...localPair("kit_local_read", "first", false, "变更后的内容"));
			f.buffers.replace("s", f.history);
		}
		await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
		expect(f.post).not.toHaveBeenCalled();
	},
);

it("已有本机原文时，辅助目录查询明确失败仍可人工批准原定云端文件", async () => {
	const f = setup();
	await f.acknowledge();
	f.history.splice(1, 0, ...localPair("kit_local_read", "read", false), ...localPair("kit_local_list", "list", true));
	f.buffers.replace("s", f.history);
	expect((await f.list()).requests[0]?.write_blocked).toBe(false);
	expect(f.post).not.toHaveBeenCalled();
	await f.allow();
	expect(f.post).toHaveBeenCalledOnce();
});

const failedTool: Record<string, string> = { 非读取: "kit_local_write", 缺工具名: "", 读取失败: "kit_local_read" };
it.each(["无原文", "未完成", "读取失败", "缺回执", "线程不符", "其他线程原文", "非读取", "缺工具名", "输出不一致"])(
	"辅助查询异常不能绕过审批证据校验（%s）",
	async (scenario) => {
		const f = setup();
		await f.acknowledge();
		const extra = localPair(failedTool[scenario] ?? "kit_local_list", "last", true);
		if (scenario === "缺回执") extra.pop();
		if (scenario === "未完成" || scenario === "线程不符") {
			const output = extra.at(-1);
			if (output)
				output.metadata = scenario === "未完成" ? { event_status: "in_progress" } : { session_thread_id: "sthr_other" };
		}
		const source = scenario === "无原文" ? [] : localPair("kit_local_read", "read", false);
		if (scenario === "其他线程原文") {
			for (const e of [...source, ...extra]) e.metadata = { session_thread_id: "sthr_other" };
		}
		f.history.splice(1, 0, ...source, ...extra);
		f.buffers.replace(
			"s",
			scenario === "输出不一致" ? f.history.filter((e) => e.event_id !== "last-result") : f.history,
		);
		await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
		expect(f.post).not.toHaveBeenCalled();
	},
);

it("准入期间中断或出现未核实的待办时，不能沿用第一次检查", async () => {
	const f = setup();
	await f.acknowledge();
	f.policy.mockResolvedValueOnce({ ...(await f.policy()), pendingIds: ["unknown"] });
	await expect(f.allow()).rejects.toMatchObject({ code: "conflict" });
	f.policy.mockImplementationOnce(async () => {
		f.buffers.append("s", { event_id: "stop", type: "interrupt" });
		return f.policy();
	});
	await expect(f.allow()).rejects.toMatchObject({ code: "conflict" });
	expect(f.post).not.toHaveBeenCalled();
});

it("已回答的澄清须有同线程完整回执，实时与历史的回复不一致时不能批准", async () => {
	const f = setup();
	await f.acknowledge();
	const ask: SessionEvent = {
		type: "function_call",
		role: "assistant",
		event_id: "ask",
		content: [
			{
				type: "data",
				data: {
					name: "kit_ask_user",
					call_id: "location",
					arguments: { questions: [{ id: "where", type: "text", prompt: "保存在哪里？" }] },
				},
			},
		],
	};
	const output: SessionEvent = {
		type: "function_call_output",
		role: "tool",
		event_id: "answer",
		content: [
			{
				type: "data",
				data: {
					call_id: "location",
					output: JSON.stringify({
						status: "submitted",
						answers: [{ questionId: "where", status: "answered", text: "云端" }],
					}),
				},
			},
		],
	};
	f.history.splice(1, 0, ask, output);
	f.buffers.replace("s", [user(), ask, { ...output, metadata: { session_thread_id: "sthr_other" } }, request, status]);
	await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
	f.buffers.replace("s", f.history);
	await f.allow();
	expect(f.post).toHaveBeenCalledOnce();
});

it("下一轮普通消息不沿用保护，也无需额外查询受保护工具策略", async () => {
	const f = setup();
	await f.acknowledge();
	await f.proof.send("s", "普通消息", false, async () => ({ event_ids: ["later"] }));
	f.history[0] = user("普通消息", "later");
	f.buffers.replace("s", f.history);
	await f.allow();
	expect(f.policy).not.toHaveBeenCalled();
	expect(f.post).toHaveBeenCalledOnce();
});

it("发送完成前及历史缺失时均不可批准，ACK 和完整回显收敛后恢复", async () => {
	const f = setup();
	let finish!: (value: { event_ids: string[] }) => void;
	const pending = new Promise<{ event_ids: string[] }>((resolve) => {
		finish = resolve;
	});
	const sending = f.proof.send("s", text, true, () => pending);
	await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
	f.history.shift();
	finish({ event_ids: ["turn"] });
	await sending;
	await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
	f.history.unshift(user());
	await f.allow();
	expect(f.post).toHaveBeenCalledOnce();
});

it("空 ACK 或结果未知时，完整可见首行也不能代替受理证明", async () => {
	const f = setup();
	await f.acknowledge([]);
	await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
	await expect(
		f.proof.send("s", text, true, async () => {
			throw new Error("lost");
		}),
	).rejects.toThrow("lost");
	await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
	expect(f.post).not.toHaveBeenCalled();
});

it("无内存或账本证明的保护轮、主消息尚未出现的写请求，均不能放行", async () => {
	const f = setup();
	await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
	f.history.shift();
	f.buffers.replace("s", f.history);
	await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
	expect(f.post).not.toHaveBeenCalled();
});

it("旧卡不能把自动待确认轮改成手选确认，也不能靠丢失来源标记扩大云写权限", async () => {
	const f = setup();
	const prompt = "把 notes.md 改成今天的日期。";
	const original = composeWriteTarget(prompt, { location: "confirm", source: "inferred" });
	await f.proof.send("s", original, true, async () => ({ event_ids: ["turn"] }));
	for (const head of [original, composeWriteTarget(prompt, { location: "confirm" })]) {
		f.history[0] = user(head);
		f.buffers.replace("s", f.history);
		expect((await f.list()).requests[0]).toMatchObject({ write_blocked: true, actionable: true });
		await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
	}
	expect(f.post).not.toHaveBeenCalled();
	await f.deny();
	expect(f.post).toHaveBeenCalledOnce();
});

it("新服务实例从成员消息账本核对真实受理 ID 和摘要，不使用另一个会话或后续审批的回执", async () => {
	const db = new DatabaseSync(":memory:");
	await migrateSqliteSchema(db);
	const services = createKitServices(testConfig({ KIT_GATEWAY: "mock", KIT_DATA_DIR: tmpdir() }), db);
	onTestFinished(async () => {
		await services.close();
		if (db.isOpen) db.close();
	});
	const now = new Date().toISOString();
	await seedUsageMember(
		db,
		{
			member_id: "owner",
			username: "owner",
			display_name: "Owner",
			has_password: true,
			status: "active",
			created_at: now,
			updated_at: now,
		},
		"unused",
	);
	const create = () =>
		services.sessions.create({
			subjectId: "owner",
			agentSlug: "assistant",
			remoteAgentId: "agent_mock_assistant",
		});
	const { session_id: id } = await create();
	const { session_id: other } = await create();
	services.gateway.getLocalTools = setup().policy;
	services.gateway.sendMessage = async (sessionId) => ({ event_ids: [sessionId === id ? "turn" : "other"] });
	await services.sessions.send(id, { text: "保存", writeTarget: target });
	await services.sessions.send(other, { text: "不相关的内容" });
	await services.usageLimits.runApproval(id, { ...decision, call_id: "prior" }, async () => ({ event_ids: ["prior"] }));
	const f = setup(new WriteApprovalProof(createSqliteDatabase(db)), id);
	f.history[0] = user("保存");
	f.buffers.replace(id, f.history);
	await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
	f.history[0] = user();
	f.buffers.replace(id, f.history);
	await f.allow();
	expect(f.post).toHaveBeenCalledOnce();
});

it.each([
	"原样复制本机 notes.md 到云端 /mnt/session/outputs/note.md",
	"复制本机 notes.md 到云端 /mnt/session/outputs/note.md，保留完整原文",
	"把本机 notes.md 原样保存到我选择的云端文件",
])("手选云端文件时仍核对单文件原文，无法证明完整性不允许写入 %s", async (text) => {
	const f = setup();
	const prompt = composeWriteTarget(text, target);
	f.history[0] = user(prompt);
	await f.proof.send("s", prompt, true, async () => ({ event_ids: ["turn"] }));
	f.buffers.replace("s", f.history);
	expect(f.proof.needsReadProof(f.history)).toBe(true);
	expect((await f.list()).requests[0]).toMatchObject({ write_blocked: true, write_block_reason: "copy_unverified" });
	await expect(f.allow()).rejects.toMatchObject({ code: "forbidden" });
	expect(f.post).not.toHaveBeenCalled();
});
