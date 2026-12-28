import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
	functionEventCompleted as completed,
	createMainTurnTracker,
	eventDataOf,
	functionThreadOf as evidenceThread,
	interruptThreadOf,
	isCloudRead,
	isInboxOnly,
	isLocalReadTool,
	isTerminalSessionStatus,
	type SessionEvent,
	sessionStatusOf,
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
const userMessage = (e: SessionEvent) => e.type === "message" && e.role === "user" && !threadIdOf(e) && !isInboxOnly(e);
const mainUser = (e: SessionEvent) => userMessage(e) && e.metadata?.kit_delivery !== "steer";
const textOf = (e: SessionEvent) => e.content?.map((b) => (b.type === "text" ? b.text : "")).join("") ?? "";

function failed(event: SessionEvent) {
	return event.is_error === true || event.metadata?.is_error === true || eventDataOf(event)?.is_error === true;
}

function matchesReceipt(
	receipt: Receipt | undefined,
	user: SessionEvent,
	original: SessionEvent,
	protectedTurn: boolean,
) {
	if (!receipt?.ids || !user.event_id || user.event_id !== original.event_id) return false;
	if (!completed(user) || !completed(original) || failed(user) || failed(original)) return false;
	const owner = evidenceThread(user);
	if (owner === null || owner !== evidenceThread(original)) return false;
	const text = textOf(user);
	if (!text || text !== textOf(original) || receipt.hash !== digest(text)) return false;
	return receipt.ids.includes(user.event_id) || (!protectedTurn && !receipt.ids.length);
}

function ordinaryTurn(state: ToolApprovalsResponse, user: SessionEvent | undefined) {
	// 旧审批及无账本身份保留现有行为。受限集合内的写工具至少要能确认本轮主消息。
	const write = state.requests.some((r) => r.tool_type === "builtin" && (r.name === "write" || r.name === "edit"));
	return !write || (!!user?.event_id && !!textOf(user) && completed(user) && !failed(user));
}

/** 只核对当前轮的安全相关输入。忽略时间戳、无关传输元数据和模型正文。 */
function facts(events: SessionEvent[], user: SessionEvent) {
	return events
		.slice(events.lastIndexOf(user) + 1)
		.filter((e) => ["interrupt", "function_call", "function_call_output", "tool_approval_request"].includes(e.type))
		.map((e) => ({
			id: e.event_id,
			type: e.type,
			thread: e.type === "interrupt" ? interruptThreadOf(e) : evidenceThread(e),
			completed: completed(e),
			failed: failed(e),
			role: e.role,
			data: eventDataOf(e),
		}));
}

type Action = ReturnType<typeof facts>[number];
const searches = new Set<unknown>(["kit_local_list", "kit_local_glob", "kit_local_grep"]);

function finishAction(
	action: Action,
	tool: unknown,
	readThreads: Set<Action["thread"]>,
	writeThreads: Set<Action["thread"]>,
) {
	const output = action.data?.output;
	if (action.role !== "tool" || typeof output !== "string") return false;
	if (!action.failed) {
		if (tool === "kit_local_read" && output) readThreads.add(action.thread);
		return true;
	}
	// 只接受已完成的显式检索错误。原读取、检索和当前云写请求须处于同一原始线程。
	return !!output && searches.has(tool) && readThreads.has(action.thread) && writeThreads.has(action.thread);
}

function validAction(action: Action, owner: string | undefined) {
	if (!action.id || !action.completed || action.thread === null) return false;
	if (action.thread !== owner && !action.thread?.startsWith("sthr_")) return false;
	return !action.failed || action.type === "function_call_output";
}

function approvalThreads(history: Action[], state: ToolApprovalsResponse) {
	const threads = new Set<Action["thread"]>();
	if (state.write_target?.location !== "cloud" || !state.write_target.path) return threads;
	// 审批 DTO 不保留动态主线程身份，按审批事件和本批调用回查原始线程。
	for (const action of history) {
		if (action.type !== "tool_approval_request") continue;
		if (
			state.requests.some(
				(r) =>
					r.request_event_id === action.id &&
					r.call_id === action.data?.call_id &&
					r.batch_id === action.data?.batch_id,
			)
		)
			threads.add(action.thread);
	}
	return threads;
}

function completeBatch(state: ToolApprovalsResponse, status?: SessionEvent) {
	if (!status || !completed(status) || failed(status) || state.requests.length !== state.pending_call_ids.length)
		return false;
	const pending = stopReasonOf(status)?.pending_function_call_ids;
	return pending == null || (Array.isArray(pending) && !pending.length);
}

/** 以主轮终态和 running 划界。排队转引导可保留 next_turn，用户回显也可能晚于工具请求。 */
function inboxTurn(events: SessionEvent[]) {
	const end = events.findLastIndex(
		(event) => isTerminalSessionStatus(sessionStatusOf(event)) && stopReasonOf(event)?.type !== "requires_action",
	);
	const current = events.slice(end + 1);
	const inputs = current.filter(userMessage);
	const user = inputs[0];
	if (!user?.event_id || !completed(user) || failed(user)) return;
	const inbox = user.metadata?.kit_delivery ? inputs : inputs.slice(1);
	for (const event of inbox) {
		const delivery = event.metadata?.kit_delivery;
		if (!event.event_id || !completed(event) || failed(event) || (delivery !== "next_turn" && delivery !== "steer"))
			return;
	}
	if (!user.metadata?.kit_delivery && !inbox.some((event) => event.metadata?.kit_delivery === "next_turn")) return;
	const running = current.find((event) => sessionStatusOf(event) === "running");
	if (!running?.event_id || current.some((event) => event.type === "interrupt")) return;
	return {
		user: user.event_id,
		inbox: inbox.map((event) => [event.event_id, event.metadata?.kit_delivery]),
		running: running.event_id,
		events: current.slice(current.indexOf(running) + 1),
	};
}

function inboxRequests(turn: ReturnType<typeof inboxTurn>, state: ToolApprovalsResponse) {
	if (!turn) return;
	const requests = turn.events.filter(
		(event) => event.type === "tool_approval_request" && eventDataOf(event)?.batch_id === state.batch_id,
	);
	for (const request of state.requests) {
		const matches = requests.filter((event) => eventDataOf(event)?.call_id === request.call_id);
		const event = matches[0];
		if (matches.length !== 1 || !event?.event_id || event.event_id !== request.request_event_id) return;
		if (!completed(event) || failed(event) || evidenceThread(event) === null) return;
	}
	return {
		user: turn.user,
		inbox: turn.inbox,
		running: turn.running,
		requests: requests.map((event) => ({
			id: event.event_id,
			thread: evidenceThread(event),
			data: eventDataOf(event),
		})),
	};
}

function interruptedOtherThread(thread: Action["thread"], state: ToolApprovalsResponse) {
	return !!thread && !state.requests.some((r) => r.session_thread_id === thread);
}

function checkActions(history: Action[], state: ToolApprovalsResponse, owner: string | undefined) {
	const writeThreads = approvalThreads(history, state);
	let direct = false;
	const pending = new Map<string, unknown>();
	const readThreads = new Set<Action["thread"]>();
	const calls = new Set<string>();
	const valid = history.every((action) => {
		const { type, thread, data } = action;
		if (!validAction(action, owner)) return false;
		if (type === "interrupt") return interruptedOtherThread(thread, state);
		if (!data || typeof data.call_id !== "string" || !data.call_id) return false;
		if (type === "tool_approval_request") return true;
		const key = JSON.stringify([thread, data.call_id]);
		if (type === "function_call_output") {
			const tool = pending.get(key);
			return pending.delete(key) && finishAction(action, tool, readThreads, writeThreads);
		}
		if (calls.has(key)) return false;
		calls.add(key);
		pending.set(key, data.name);
		const read = isLocalReadTool(data.name);
		direct ||= read;
		return read || protectedFunctions.has(data.name);
	});
	if (valid && !pending.size) return { direct };
}

/** 成员复用用量账本。无用量账本的受保护轮仅在本进程保留发送摘要和回执 ID。 */
export class WriteApprovalProof {
	private readonly receipts = new Map<string, Receipt>();

	constructor(private readonly db?: StoreDatabase) {}

	/** 只有同轮直接引导可保留原授权。排队项可能已撤回、转为引导或进入新轮。 */
	ambiguousInbox(events: SessionEvent[]) {
		const last = events.findLastIndex(userMessage);
		const delivery = events[last]?.metadata?.kit_delivery;
		const start = events.findLastIndex(mainUser);
		// 新一轮 running 可能先于用户回显，不能把新的待办挂到旧用户的授权上。
		const turns = createMainTurnTracker();
		if (start >= 0 && events.slice(start + 1).some((event) => turns.observe(event))) return true;
		if (!delivery) return false;
		if (delivery !== "steer" || start < 0 || events[start]?.metadata?.kit_delivery) return true;
		return events
			.slice(start + 1, last)
			.some(
				(e) =>
					(e.type === "interrupt" && !interruptThreadOf(e)) ||
					(isTerminalSessionStatus(sessionStatusOf(e)) && stopReasonOf(e)?.type !== "requires_action"),
			);
	}

	async send(id: string, text: string, track: boolean, send: () => Promise<{ event_ids: string[] }>) {
		const previous = this.receipts.get(id);
		if (!track && !previous) return send();
		const current: Receipt = { hash: digest(text) };
		// 先登记再调用 Provider。未完成、结果未知或缺失 ACK 时均不能沿用前一轮批准依据。
		this.receipts.set(id, current);
		try {
			const result = await send();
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

	/** 新轮不继承写入目标。只允许本批已核实的内置只读工具进入人工确认。 */
	verifiedInboxRead(state: ToolApprovalsResponse, events: SessionEvent[], live: SessionEvent[], status?: SessionEvent) {
		if ((state.write_target && state.write_target.location !== "none") || !completeBatch(state, status)) return false;
		if (!state.requests.every((request) => request.write_blocked || isCloudRead(request.tool_type, request.name)))
			return false;
		const history = inboxRequests(inboxTurn(events), state);
		return !!history && isDeepStrictEqual(history, inboxRequests(inboxTurn(live), state));
	}

	/** 仅依据本轮消息、同一批次和一致的实时/历史事实决定能否继续人工审批。 */
	async verifiedApproval(
		id: string,
		state: ToolApprovalsResponse,
		events: SessionEvent[],
		live: SessionEvent[],
		status: SessionEvent | undefined,
		verifyDirectTools: () => Promise<boolean>,
	): Promise<boolean> {
		if (this.ambiguousInbox(events) || this.ambiguousInbox(live)) return false;
		const receipt = await this.latest(id);
		const user = events.findLast(mainUser);
		const original = live.findLast(mainUser);
		const protectedTurn = !!state.write_target || !!writeScope(live);
		if (!protectedTurn && !receipt) return ordinaryTurn(state, user);
		if (!user || !original || !matchesReceipt(receipt, user, original, protectedTurn)) return false;
		if (!protectedTurn) return true;
		if (!state.write_target || !completeBatch(state, status)) return false;
		const owner = evidenceThread(user);
		if (owner === null) return false;
		const history = facts(events, user);
		if (!isDeepStrictEqual(history, facts(live, original))) return false;
		const actions = checkActions(history, state, owner);
		return !!actions && (!actions.direct || (await verifyDirectTools()));
	}
}
