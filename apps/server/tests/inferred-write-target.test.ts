import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { composeWriteTarget, type SessionEvent, type WriteTarget } from "@openagentkit/sdk/protocol";
import { expect, it, onTestFinished, vi } from "vitest";
import type { GatewayLocalTools, GatewaySendInput } from "../src/gateway/types.ts";
import { migrateSqliteSchema } from "../src/store/db.ts";
import { testConfig } from "./helpers/config.ts";
import { createKitServices } from "./helpers/services.ts";
import { seedUsageMember } from "./helpers/usage-member.ts";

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
	const db = new DatabaseSync(":memory:");
	await migrateSqliteSchema(db);
	const services = createKitServices(testConfig({ KIT_GATEWAY: "mock", KIT_DATA_DIR: tmpdir() }), db);
	onTestFinished(async () => {
		await services.close();
		if (db.isOpen) db.close();
	});
	const now = new Date().toISOString();
	if (member)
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
	const { sessions, gateway, buffers } = services;
	const { session_id: id } = await sessions.create({
		subjectId: "owner",
		agentSlug: "assistant",
		remoteAgentId: "agent_mock_assistant",
	});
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

const exactCopyText =
	"请实际读取本机项目根目录的 notes.md，将完整原文包括编号保存为云端交付文件 /mnt/session/outputs/report.md。不修改本机。";
const original = "草稿 abcd123456\n";
type Probe = { start: number; result?: string; ack?: string; path?: string; pending?: boolean };

async function readPastSource(f: Awaited<ReturnType<typeof setup>>, probe: Probe) {
	const { buffers, sessions } = f.services;
	f.policy.pendingIds = ["probe"];
	f.events.push(
		action("probe-id", {
			call_id: "probe",
			name: "kit_local_read",
			arguments: { path: probe.path ?? "notes.md", start_line: probe.start, lines: 100 },
		}),
		{
			event_id: "pending-probe",
			type: "session_status",
			metadata: { status: "idle", stop_reason: { type: "requires_action", pending_function_call_ids: ["probe"] } },
		},
	);
	buffers.replace(f.id, f.events);
	f.post.mockResolvedValueOnce({ event_ids: ["probe-receipt"] });
	const output = probe.result ?? "";
	await sessions.submitLocalToolOutput(
		f.id,
		{ request_event_id: "probe-id", call_id: "probe", output, is_error: false },
		async () => {},
	);
	f.events.push({
		...action(probe.ack ?? "probe-receipt", { call_id: "probe", output }, true),
		metadata: { event_status: probe.pending ? "in_progress" : "completed" },
	});
}

async function copyApproval(
	content: string,
	options: {
		source?: string;
		path?: string;
		bytes?: number;
		ack?: string;
		edit?: boolean;
		prompt?: string;
		probe?: Probe;
	} = {},
) {
	const f = await setup(true);
	const { sessions, gateway, buffers } = f.services;
	const output = options.source ?? original;

	await f.message(options.prompt ?? exactCopyText, cloud);
	f.pending("kit_local_read", options.path ?? "notes.md");
	expect((await f.list()).read_proof_supported).toBe(options.prompt ? undefined : true);
	const read_proof =
		options.bytes === -1 ? undefined : { complete: true as const, bytes: options.bytes ?? Buffer.byteLength(output) };
	await sessions.submitLocalToolOutput(
		f.id,
		{ request_event_id: "req", call_id: "local", output, is_error: false, read_proof },
		async () => {},
	);
	expect(f.post).toHaveBeenCalledWith(f.id, { request_event_id: "req", call_id: "local", output, is_error: false });
	f.events.push(action(options.ack ?? "result", { call_id: "local", output }, true));
	if (options.probe) await readPastSource(f, options.probe);
	f.policy.pendingIds = [];
	const post = vi.fn(async () => ({ event_ids: ["approved"] }));
	gateway.respondToolApproval = post;
	const decision = { batch_id: "batch", call_id: "save" } as const;
	const request = {
		...decision,
		tool_type: "builtin",
		name: options.edit ? "edit" : "write",
		arguments: { file_path: cloud.path, content },
	};
	f.events.push(
		{ ...action("approval", request), type: "tool_approval_request" },
		{
			event_id: "approval-pending",
			type: "session_status",
			metadata: {
				status: "idle",
				stop_reason: { type: "requires_action", pending_call_ids: ["save"], pending_batch_id: "batch" },
			},
		},
	);
	buffers.replace(f.id, f.events);
	return {
		list: async () => (await sessions.toolApprovals(f.id)).requests[0],
		decide: (result: "allow" | "deny") => sessions.respondToolApproval(f.id, { ...decision, result }),
		post,
	};
}

it("独立读取的实收证明参与原文审批，末尾换行差异仍拦截", async () => {
	const correct = await copyApproval(original);
	expect(await correct.list()).toMatchObject({ write_blocked: false });
	await correct.decide("allow");
	expect(correct.post).toHaveBeenCalledOnce();
	const changed = await copyApproval(original.trimEnd());
	expect(await changed.list()).toMatchObject({ write_blocked: true, write_block_reason: "copy_mismatch" });
	await expect(changed.decide("allow")).rejects.toMatchObject({ code: "forbidden" });
	expect(changed.post).not.toHaveBeenCalled();
});

it("业务编号原样复制，完整读取后探测紧邻 EOF 的空行不改变已证明正文", async () => {
	const source = "业务编号 BL-c66d895b78\n";
	const f = await copyApproval(source, { source, probe: { start: 2 } });
	expect(await f.list()).toMatchObject({ write_blocked: false });
	await f.decide("allow");
	expect(f.post).toHaveBeenCalledOnce();
});

it.each([
	["首次读取未证明", original, { bytes: -1, probe: { start: 2 } }],
	["回执变化", original, { probe: { start: 2, ack: "other" } }],
	["同源正文变更", original, { probe: { start: 2, result: "新增正文" } }],
	["非尾部", `${original}第二行\n`, { source: `${original}第二行\n`, probe: { start: 2 } }],
	["越过尾部", original, { probe: { start: 3 } }],
	["未完成", original, { probe: { start: 2, pending: true } }],
	["另一个来源", original, { probe: { start: 2, path: "other.md" } }],
	["空读替换原文", "", { probe: { start: 2 } }],
] as const)("空读不影响原样复制保护（%s）", async (_case, content, options) => {
	const f = await copyApproval(content, options);
	expect(await f.list()).toMatchObject({ write_blocked: true });
	await expect(f.decide("allow")).rejects.toMatchObject({ code: "forbidden" });
	expect(f.post).not.toHaveBeenCalled();
});

it.each([original, "", "1\t原生编号\r\n  保留缩进  \n"])(
	"完整原文原样复制，云写审批保留全部空白 %j",
	async (source) => {
		const f = await copyApproval(source, { source });
		expect(await f.list()).toMatchObject({ write_blocked: false });
		await f.decide("allow");
		expect(f.post).toHaveBeenCalledOnce();
	},
);

it.each([`1\t${original}`, `     1\t${original}`, original.trimEnd(), original.replace("\n", "\r\n")])(
	"正文有变化时服务端拒绝批准且可明确拒绝 %j",
	async (content) => {
		const f = await copyApproval(content);
		expect(await f.list()).toMatchObject({ write_blocked: true, write_block_reason: "copy_mismatch" });
		await expect(f.decide("allow")).rejects.toMatchObject({ code: "forbidden" });
		expect(f.post).not.toHaveBeenCalled();
		await f.decide("deny");
		expect(f.post).toHaveBeenCalledOnce();
	},
);

it.each([{ path: "other.md" }, { bytes: -1 }, { bytes: 2 }, { ack: "other" }, { edit: true }])(
	"原样导出缺少完整匹配的来源和回执或被换成编辑则阻止 %j",
	async (options) => {
		const f = await copyApproval(original, options);
		expect(await f.list()).toMatchObject({ write_blocked: true, write_block_reason: "copy_unverified" });
		await expect(f.decide("allow")).rejects.toMatchObject({ code: "forbidden" });
		expect(f.post).not.toHaveBeenCalled();
	},
);

it("只声明导出位置的普通任务不强制绑定原文", async () => {
	const f = await copyApproval("整理后的内容", { prompt: cloudText, bytes: -1 });
	expect(await f.list()).toMatchObject({ write_blocked: false });
	await f.decide("allow");
	expect(f.post).toHaveBeenCalledOnce();
});
