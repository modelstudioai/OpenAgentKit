import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
	eventDataOf,
	inferExactCopy,
	interruptThreadOf,
	isDirectLocalTool,
	isLocalReadTool,
	type LocalToolCall,
	type LocalToolOutput,
	parseToolArguments,
	type SessionEvent,
	stopReasonOf,
	type ToolApprovalsResponse,
	threadIdOf,
	writeScope,
} from "@openagentkit/sdk/protocol";
import { Like } from "typeorm";
import { KitUsageLimitRequestsEntity } from "../../../entity/tables/kit-usage-limit-requests.entity.ts";
import { GatewaySendRejectedError } from "../../../gateway/shared/send-error.ts";
import type { StoreDatabase } from "../../../store/database.ts";
import type { EventBufferRegistry } from "../../../utils/event-buffer.ts";

type Receipt = { hash: string; ids?: string[] };

const protectedFunctions = new Set<unknown>(["kit_local_catalog", "kit_ask_user"]);
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const mainUser = (e: SessionEvent) => e.type === "message" && e.role === "user" && !threadIdOf(e);
const textOf = (e: SessionEvent) => e.content?.map((b) => (b.type === "text" ? b.text : "")).join("") ?? "";
const incomplete = (e: SessionEvent) =>
	e.metadata?.event_status === "in_progress" || e.is_error === true || e.metadata?.is_error === true;

function matchesReceipt(
	receipt: Receipt | undefined,
	user: SessionEvent,
	original: SessionEvent,
	protectedTurn: boolean,
) {
	if (!receipt?.ids || !user.event_id || user.event_id !== original.event_id) return false;
	if (incomplete(user) || incomplete(original)) return false;
	const text = textOf(user);
	if (!text || text !== textOf(original) || receipt.hash !== digest(text)) return false;
	return receipt.ids.includes(user.event_id) || (!protectedTurn && !receipt.ids.length);
}

function ordinaryTurn(state: ToolApprovalsResponse, user: SessionEvent | undefined) {
	// 旧审批及无账本身份保留现有行为。受限集合内的写工具至少要能确认本轮主消息。
	const write = state.requests.some((r) => r.tool_type === "builtin" && (r.name === "write" || r.name === "edit"));
	return !write || (!!user?.event_id && !!textOf(user) && !incomplete(user));
}

// 只有 thrd_main 与缺省等价。动态主线程在 SDK 的通用投影中会省略，复制校验须保留其原值。
function copyThread(event: SessionEvent) {
	const { thread_id, session_thread_id } = event.metadata ?? {};
	if (thread_id != null && session_thread_id != null && thread_id !== session_thread_id) return null;
	const thread = thread_id ?? session_thread_id;
	if (thread == null || thread === "thrd_main") return;
	return typeof thread === "string" && /^(?:thrd|sthr)_[\w-]+$/.test(thread) ? thread : null;
}

/** 只核对当前轮的安全相关输入。忽略时间戳、生成进度以外的传输元数据和模型正文。 */
function facts(events: SessionEvent[], user: SessionEvent, exact = false) {
	return events
		.slice(events.lastIndexOf(user) + 1)
		.filter((e) => ["interrupt", "function_call", "function_call_output", "tool_approval_request"].includes(e.type))
		.map((e) => ({
			id: e.event_id,
			type: e.type,
			thread: e.type === "interrupt" ? interruptThreadOf(e) : threadIdOf(e),
			copyThread: exact ? copyThread(e) : undefined,
			completed: exact && e.metadata?.event_status === "completed",
			running: e.metadata?.event_status === "in_progress",
			failed: e.is_error === true || e.metadata?.is_error === true || eventDataOf(e)?.is_error === true,
			role: e.role,
			data: eventDataOf(e),
		}));
}

type Action = ReturnType<typeof facts>[number];
type CopyRead = { turn: string; proofs: Set<string>; probes: Set<string> };

// 只关联已受理的完整本机读取。保留摘要，不保留参数、路径或正文。
function readKey(
	thread: string | undefined,
	request: string,
	call: unknown,
	output: string | undefined,
	input: Record<string, unknown>,
	content: string,
) {
	const owner = thread === "thrd_main" ? undefined : thread;
	return digest(JSON.stringify([owner, request, call, output, input.path, input.start_line, input.lines, content]));
}

function copyIntent(user: SessionEvent) {
	const text = textOf(user);
	// 受保护主消息的第一行是 Kit 写入限制，只有后面的用户需求能声明原样复制。
	const target = writeScope([user])?.target;
	return inferExactCopy(
		text.slice(text.indexOf("\n") + 1),
		target?.location === "cloud" && !target.source ? target.path : undefined,
	);
}

function pastFirstLine(input: Record<string, unknown>) {
	return typeof input.start_line === "number" && Number.isInteger(input.start_line) && input.start_line > 1;
}

function readKind(input: Record<string, unknown>, output: LocalToolOutput) {
	if (!output.read_proof && output.output === "" && pastFirstLine(input)) return "probe";
	if (input.start_line !== undefined && input.start_line !== 1) return;
	if (output.read_proof?.complete && output.read_proof.bytes === Buffer.byteLength(output.output)) return "full";
}

function sourceRequest(event: Action, path: string, previous?: string) {
	if (event.type !== "function_call" || localFileTool(event.data) !== "kit_local_read" || !event.id) return;
	const input = parseToolArguments(event.data?.arguments);
	if (!input || (input.path !== path && !pastFirstLine(input))) return;
	const prior = input.path === path ? previous : undefined;
	return { id: event.id, input, prior };
}

// 只允许先前已证实的同源快照探测紧邻文件末尾的下一行。空读绝不成为新原文。
function atEnd(input: Record<string, unknown>, prior: string) {
	const next = prior.split("\n").length + (prior.endsWith("\n") ? 0 : 1);
	return !!prior && pastFirstLine(input) && input.start_line === next;
}

function sourceOutput(event: Action, request: NonNullable<ReturnType<typeof sourceRequest>>, reads: CopyRead) {
	const output = event.data?.output;
	if (event.type !== "function_call_output" || event.failed || event.role !== "tool" || typeof output !== "string")
		return;
	if (event.copyThread === null) return;
	const key = readKey(event.copyThread, request.id, event.data?.call_id, event.id, request.input, output);
	if (reads.proofs.has(key)) return output;
	if (event.completed && output === "" && request.prior && reads.probes.has(key) && atEnd(request.input, request.prior))
		return request.prior;
}

function confirmedSource(
	history: Action[],
	reads: CopyRead,
	approval: ToolApprovalsResponse["requests"][number],
	path: string,
) {
	const pending = new Map<unknown, NonNullable<ReturnType<typeof sourceRequest>>>();
	let content: string | undefined;
	for (const event of history.filter((e) => e.thread === approval.session_thread_id)) {
		if (event.id === approval.request_event_id) return pending.size ? undefined : content;
		const call = event.data?.call_id;
		const source = sourceRequest(event, path, content);
		if (source) pending.set(call, source);
		const request = pending.get(call);
		if (!request || source) continue;
		const output = sourceOutput(event, request, reads);
		if (output === undefined || (content !== undefined && content !== output)) return;
		content = output;
		pending.delete(call);
	}
}

function localFileTool(data: Action["data"]) {
	return isLocalReadTool(data?.name) ? data.name : undefined;
}

const searches = new Set<unknown>(["kit_local_list", "kit_local_glob", "kit_local_grep"]);

function finishAction(action: Action, tool: unknown, readThreads: Set<Action["thread"]>, state: ToolApprovalsResponse) {
	const output = action.data?.output;
	const hasResult = action.role === "tool" && typeof output === "string" && output.length > 0;
	if (!action.failed) {
		if (tool === "kit_local_read" && hasResult) readThreads.add(action.thread);
		return true;
	}
	// 仅在同线程已拿到原文且云端文件已锁定时，允许用户继续审核。辅助检索失败不授予写权限。
	const target = state.write_target;
	return (
		!!target?.path &&
		target.location === "cloud" &&
		hasResult &&
		searches.has(tool) &&
		readThreads.has(action.thread) &&
		state.requests.some((r) => r.session_thread_id === action.thread)
	);
}

function validAction({ id, running, failed, type }: Action) {
	return !!id && !running && (!failed || type === "function_call_output");
}

function hasDirectCall(history: Action[]) {
	return history.some((e) => e.type === "function_call" && isDirectLocalTool(e.data?.name));
}

function unresolvedFunctions(status: SessionEvent) {
	const pending = stopReasonOf(status)?.pending_function_call_ids;
	return pending != null && (!Array.isArray(pending) || pending.length > 0);
}

function interruptedOtherThread(thread: Action["thread"], state: ToolApprovalsResponse) {
	return !!thread && !state.requests.some((r) => r.session_thread_id === thread);
}

function completeActions(history: Action[], state: ToolApprovalsResponse) {
	const pending = new Map<string, unknown>();
	const readThreads = new Set<Action["thread"]>();
	const calls = new Set<string>();
	const valid = history.every((action) => {
		const { type, thread, data } = action;
		if (!validAction(action)) return false;
		if (type === "interrupt") return interruptedOtherThread(thread, state);
		if (!data || typeof data.call_id !== "string" || !data.call_id) return false;
		if (type === "tool_approval_request") return true;
		const key = JSON.stringify([thread, data.call_id]);
		if (type === "function_call_output") {
			const tool = pending.get(key);
			return pending.delete(key) && finishAction(action, tool, readThreads, state);
		}
		if (calls.has(key)) return false;
		calls.add(key);
		const tool = localFileTool(data);
		pending.set(key, tool);
		return protectedFunctions.has(data.name) || !!tool;
	});
	return valid && !pending.size;
}

/** 成员复用用量账本。无用量账本的受保护轮仅在本进程保留发送摘要和回执 ID。 */
export class WriteApprovalProof {
	private readonly receipts = new Map<string, Receipt>();
	private readonly reads = new Map<string, CopyRead>();

	constructor(private readonly db?: StoreDatabase) {}

	async send(id: string, text: string, track: boolean, send: () => Promise<{ event_ids: string[] }>) {
		const previous = this.receipts.get(id);
		if (!track && !previous && !this.reads.has(id)) return send();
		const current: Receipt = { hash: digest(text) };
		// 先登记再调用 Provider。未完成、结果未知或缺失 ACK 时均不能沿用前一轮批准依据。
		this.receipts.set(id, current);
		try {
			const result = await send();
			this.reads.delete(id);
			current.ids = [...result.event_ids];
			if (!track && current.ids.length && this.receipts.get(id) === current) this.forget(id);
			return result;
		} catch (error) {
			if (error instanceof GatewaySendRejectedError && this.receipts.get(id) === current) {
				if (previous) this.receipts.set(id, previous);
				else this.receipts.delete(id);
			}
			throw error;
		}
	}

	forget(id: string) {
		this.receipts.delete(id);
		this.reads.delete(id);
	}

	needsReadProof(events: SessionEvent[]) {
		const user = events.findLast(mainUser);
		return !!user && !!copyIntent(user);
	}

	acceptedRead(id: string, turn: string, call: LocalToolCall, output: LocalToolOutput, ids: string[]) {
		if (output.is_error || ids.length !== 1 || !ids[0]) return;
		const input = call.name === "kit_local_read" ? call.arguments : undefined;
		if (!input) return;
		const kind = readKind(input, output);
		if (!kind) return;
		const key = readKey(call.session_thread_id, call.request_event_id, call.call_id, ids[0], input, output.output);
		const current = this.reads.get(id);
		if (current?.turn === turn) {
			const records = kind === "full" ? current.proofs : current.probes;
			if (records.size < 1024) records.add(key);
			return;
		}
		if (kind === "probe") return;
		if (this.reads.size >= 1024) this.reads.delete(this.reads.keys().next().value ?? "");
		this.reads.set(id, { turn, proofs: new Set([key]), probes: new Set() });
	}

	/** 仅在主消息、实时和历史动作以及当前审批都已通过原校验后比较内容。 */
	copyBlock(id: string, state: ToolApprovalsResponse, events: SessionEvent[]) {
		const user = events.findLast(mainUser);
		if (!user?.event_id || state.write_target?.location !== "cloud") return;
		const intent = copyIntent(user);
		if (!intent) return;
		const reads = this.reads.get(id);
		const [request] = state.requests;
		if (request?.name !== "write" || reads?.turn !== user.event_id) return "copy_unverified";
		const args = parseToolArguments(request.arguments);
		if (args?.file_path !== intent.targetPath || typeof args.content !== "string") return "copy_unverified";
		const history = facts(events, user, true);
		const owner = copyThread(user);
		if (owner === null || history.some((e) => e.copyThread !== (e.thread ?? owner))) return "copy_unverified";
		const source = confirmedSource(history, reads, request, intent.sourcePath);
		if (source === undefined) return "copy_unverified";
		if (source !== args.content) return "copy_mismatch";
	}

	private async latest(id: string): Promise<Receipt | undefined> {
		const memory = this.receipts.get(id);
		if (memory || !this.db) return memory;
		// 仅查询当前会话的主消息。审批、澄清和本机输出的受理不能覆盖主消息的证明。
		const [last, previous] = await this.db.read((manager) =>
			manager.find(KitUsageLimitRequestsEntity, {
				select: { request_hash: true, status: true, event_ids: true, created_at: true },
				where: { session_id: id, request_key: Like("message:%") },
				order: { created_at: "DESC" },
				take: 2,
			}),
		);
		if (!last) return;
		const hash = last.request_hash;
		if (last.created_at === previous?.created_at || !["accepted", "settled"].includes(last.status)) return { hash };
		try {
			const ids: unknown = JSON.parse(last.event_ids ?? "null");
			if (Array.isArray(ids) && ids.every((v) => typeof v === "string" && v)) return { hash, ids };
		} catch {
			// 无效回执不能用可见文本追认。
		}
		return { hash };
	}

	observe(id: string, buffers: EventBufferRegistry) {
		const buffer = buffers.ensure(id);
		const { epoch, sequence } = buffer;
		const receipt = this.receipts.get(id);
		const ids = receipt?.ids;
		return () =>
			buffer === buffers.get(id) &&
			buffer.epoch === epoch &&
			buffer.sequence === sequence &&
			receipt === this.receipts.get(id) &&
			receipt?.ids === ids;
	}

	/** 本机轮询可以没有活跃订阅。复用已读历史与发送账本，不为核对目标重新建立上游连接。 */
	async verifiedLocal(id: string, events: SessionEvent[], original?: SessionEvent) {
		const user = events.findLast(mainUser);
		return !!user && matchesReceipt(await this.latest(id), user, original ?? user, true);
	}

	async verified(
		id: string,
		state: ToolApprovalsResponse,
		events: SessionEvent[],
		live: SessionEvent[],
		status?: SessionEvent,
		verifyDirectTools?: () => Promise<boolean>,
	) {
		const receipt = await this.latest(id);
		const user = events.findLast(mainUser);
		const original = live.findLast(mainUser);
		const protectedTurn = !!state.write_target || !!writeScope(live);
		if (!protectedTurn && !receipt) return ordinaryTurn(state, user);
		if (!user || !original || !matchesReceipt(receipt, user, original, protectedTurn)) return false;
		if (!protectedTurn) return true;
		if (!state.write_target || !status || state.requests.length !== state.pending_call_ids.length) return false;
		if (unresolvedFunctions(status)) return false;
		const exact = state.write_target.location === "cloud" && !!copyIntent(user);
		if (exact && copyThread(user) !== copyThread(original)) return false;
		const history = facts(events, user, exact);
		if (!isDeepStrictEqual(history, facts(live, original, exact))) return false;
		if (hasDirectCall(history) && !(await verifyDirectTools?.())) return false;
		return completeActions(history, state);
	}
}
