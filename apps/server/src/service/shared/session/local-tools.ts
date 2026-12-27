import { isDeepStrictEqual } from "node:util";
import {
	ClarificationArgumentsSchema,
	type ClarificationCall,
	type ClarificationResponse,
	clarificationFunctionName,
	clarificationResult,
	createMainTurnTracker,
	eventDataOf,
	functionEventCompleted,
	functionThreadOf,
	interruptThreadOf,
	isInboxOnly,
	isLocalExtension,
	isLocalReadTool,
	isTerminalSessionStatus,
	KitError,
	kitLocalFunctions,
	type LocalToolCall,
	LocalToolCallSchema,
	LocalToolDefinitionSchema,
	type LocalToolOutput,
	type LocalToolState,
	matchFileWrite,
	normalizeFunctionThread,
	parseToolArguments,
	type SessionEvent,
	sessionStatusOf,
	stopReasonOf,
	threadIdOf,
	toolIdentityConflict,
	type WriteTarget,
	writeScope,
} from "@openagentkit/sdk/protocol";
import type { GatewayLocalTools, ProviderGateway } from "../../../gateway/types.ts";
import { createEventBufferRegistry, type EventBufferRegistry } from "../../../utils/event-buffer.ts";
import type { Metrics } from "../../../utils/metrics.ts";
import type { UsageLimitService } from "../usage/usage-limits.ts";
import { FunctionOutputQueue, type FunctionSubmission } from "./function-output.ts";
import type { SessionHistoryService } from "./session-history.ts";
import type { SessionStreams } from "./session-streams.ts";
import type { WriteApprovalProof } from "./write-approval-proof.ts";

const preset = new Set(kitLocalFunctions().map((tool) => tool.name));

type FunctionCall =
	| LocalToolCall
	| (Omit<LocalToolCall, "name" | "arguments"> & {
			name: typeof clarificationFunctionName;
			questions: ClarificationCall["questions"];
	  });

type Identity = Pick<LocalToolOutput, "request_event_id" | "call_id" | "session_thread_id">;
type Match = { turn: string | undefined; call: FunctionCall };
type Target = {
	identity: Identity | LocalToolOutput;
	kind: "local" | "clarification";
	original?: Match;
	inferred?: WriteTarget | null;
};

type FunctionSnapshot = {
	protection?: GatewayLocalTools["writeProtection"];
	mode: LocalToolState["mode"];
	pending: FunctionCall[];
	events: SessionEvent[];
	turn_event_id?: string;
	pendingIds?: string[];
	scope?: ReturnType<typeof writeScope>;
	turnUnconfirmed?: boolean;
	transient?: "buffer_changed" | "detail_changed" | "history_behind";
	interrupted?: boolean;
};

function writeBlocked(scope: NonNullable<FunctionSnapshot["scope"]>) {
	return (
		scope.writes.size > 0 ||
		(scope.unanswered && scope.local) ||
		(scope.target.source === "inferred" && scope.target.location === "confirm")
	);
}

function targetForPending(state: FunctionSnapshot) {
	const { scope } = state;
	if (!scope) return {};
	if (
		!state.protection ||
		(scope.target.source === "inferred" && scope.target.location === "cloud" && state.protection !== "approval")
	)
		throw new KitError("conflict", "无法核实本轮云端写入限制，请停止并检查会话配置");
	return { write_target: scope.target, ...(writeBlocked(scope) ? { write_blocked: true } : {}) };
}

/** 仅核对成功回填。拒绝、执行失败等原始回执仍须交还同一调用。 */
function validProtectedOutput(scope: NonNullable<FunctionSnapshot["scope"]>, call: LocalToolCall, output: string) {
	if (call.name === "kit_local_catalog") {
		const tools = parseToolArguments(output)?.tools;
		return Array.isArray(tools) && tools.length === 0;
	}
	if (isLocalReadTool(call.name)) return true;
	return !writeBlocked(scope) && !!matchFileWrite(scope.target, "local", call);
}

function comparable(call: FunctionCall | undefined) {
	return call && { ...call, session_thread_id: normalizeFunctionThread(call.session_thread_id) };
}

function completed(event: SessionEvent) {
	return functionEventCompleted(event) && !event.is_error && !event.metadata?.is_error;
}

function functionData(event: SessionEvent) {
	if (!completed(event) || event.content?.length !== 1 || event.content[0]?.type !== "data") return;
	const data = eventDataOf(event);
	return data?.is_error ? undefined : data;
}

function parseCall(event: SessionEvent): FunctionCall | undefined {
	if (!event.event_id || event.type !== "function_call" || event.role !== "assistant") return;
	const data = functionData(event);
	if (!data || typeof data.call_id !== "string" || !data.call_id) return;
	const thread = functionThreadOf(event);
	if (thread === null) return;
	const identity = {
		request_event_id: event.event_id,
		call_id: data.call_id,
		// 主线程缺省只在配对、去重时等价于 thrd_main，回填保留原字段。
		...(event.metadata?.thread_id != null || event.metadata?.session_thread_id != null
			? { session_thread_id: thread }
			: {}),
	};
	const args = parseToolArguments(data.arguments);
	if (data.name === clarificationFunctionName) {
		return {
			...identity,
			name: clarificationFunctionName,
			questions: ClarificationArgumentsSchema.safeParse(args).data?.questions ?? null,
		};
	}
	return LocalToolCallSchema.safeParse({ ...identity, name: data.name, arguments: args }).data;
}

const boundary = (event: SessionEvent) =>
	(event.type === "interrupt" && !interruptThreadOf(event)) ||
	(event.type === "message" &&
		event.role === "user" &&
		!isInboxOnly(event) &&
		event.metadata?.kit_delivery !== "steer" &&
		!threadIdOf(event));

/** 实时已收到新用户轮、停止或回填，历史还未追上时不投递旧请求。 */
function consistent(history: SessionEvent[], live: SessionEvent[]) {
	const byId = new Map(history.map((event) => [event.event_id, event]));
	for (const event of live) {
		if (!boundary(event) && !["interrupt", "function_call", "function_call_output"].includes(event.type)) continue;
		const found = event.event_id && byId.get(event.event_id);
		if (!found || event.type !== found.type) return false;
		if (event.type === "interrupt" && interruptThreadOf(event) !== interruptThreadOf(found)) return false;
		if (
			event.type === "function_call" &&
			!isDeepStrictEqual(comparable(parseCall(event)), comparable(parseCall(found)))
		)
			return false;
	}
	return true;
}

function snapshotChange(
	changed: boolean,
	initial: GatewayLocalTools,
	detail: GatewayLocalTools,
	events: SessionEvent[],
	live: SessionEvent[],
): FunctionSnapshot["transient"] {
	if (changed) return "buffer_changed";
	if (!isDeepStrictEqual(initial, detail)) return "detail_changed";
	if (!consistent(events, live)) return "history_behind";
}

/** 转引导可能仍带 next_turn。原请求用于定位待办，只有同轮直接读取可恢复，写入仍须单独核对。 */
function originalCalls(events: SessionEvent[], pending: Set<string>) {
	const start = events.findLastIndex((event) => boundary(event) && event.metadata?.kit_delivery !== "next_turn");
	const turn = events[start];
	if (!turn?.event_id || turn.type !== "message" || !completed(turn)) return;
	const owner = functionThreadOf(turn);
	if (!owner) return;
	const tail = events.slice(start + 1);
	const tracker = createMainTurnTracker();
	if (tail.some((event) => tracker.observe(event))) return;
	const calls = selectCalls(tail, pending, owner);
	if (!calls.length) return;
	const first = tail.findIndex((event) => boundary(event) && event.metadata?.kit_delivery === "next_turn");
	const before = tail.slice(0, first);
	if (
		!before.some(
			(event) => sessionStatusOf(event) === "running" || calls.some((call) => call.request_event_id === event.event_id),
		)
	)
		return;
	const readsOnly = !writeScope([turn]) && calls.every((call) => isLocalReadTool(call.name));
	return { turn_event_id: turn.event_id, pending: calls, readsOnly };
}

/** 澄清不使用本机授权。新轮的 running 可以先于用户回显和问题，旧轮的中断和回填不得跨越终态。 */
function clarificationCalls(events: SessionEvent[], pending: Set<string>) {
	const end = events.findLastIndex(
		(event) => isTerminalSessionStatus(sessionStatusOf(event)) && stopReasonOf(event)?.type !== "requires_action",
	);
	const current = events.slice(end + 1);
	const mainInput = (event: SessionEvent) =>
		event.type === "message" && event.role === "user" && !threadIdOf(event) && !isInboxOnly(event);
	const ordinary = current.findLastIndex((event) => mainInput(event) && !event.metadata?.kit_delivery);
	const start = ordinary >= 0 ? ordinary : current.findIndex(mainInput);
	const turn = current[start];
	if (!turn?.event_id || !completed(turn)) return;
	const owner = functionThreadOf(turn);
	if (!owner) return;
	const running = current.findIndex((event) => sessionStatusOf(event) === "running");
	const first = ordinary < 0 && running >= 0 ? Math.min(start, running) : start;
	const tail = current.slice(first + 1);
	if (tail.some((event) => event.type === "interrupt" && !interruptThreadOf(event))) return;
	return { turn_event_id: turn.event_id, pending: selectCalls(tail, pending, owner), readsOnly: false };
}

function currentCalls(
	events: SessionEvent[],
	status: SessionEvent | undefined,
	current: GatewayLocalTools,
	kind: Target["kind"],
) {
	if (!status || sessionStatusOf(status) !== "idle" || !current.requiresAction || current.status !== "idle") return;
	const reason = stopReasonOf(status);
	if (reason?.type !== "requires_action" || !Array.isArray(reason.pending_function_call_ids)) return;
	const ids = new Set(reason.pending_function_call_ids);
	const pending = new Set(current.pendingIds.filter((id) => ids.has(id)));
	if (kind === "clarification") return clarificationCalls(events, pending);
	const start = events.findLastIndex(boundary);
	const turn = events[start];
	if (!turn?.event_id || turn.type !== "message" || !completed(turn)) return;
	const owner = functionThreadOf(turn);
	if (!owner) return;
	if (turn.metadata?.kit_delivery === "next_turn") {
		const original = originalCalls(events, pending);
		if (original) return original;
	}
	return {
		turn_event_id: turn.event_id,
		pending: selectCalls(events.slice(start + 1), pending, owner),
		readsOnly: false,
	};
}

function requestId(event: SessionEvent, handled: Set<string>) {
	if (event.type !== "function_call" && event.type !== "function_call_output") return;
	const id = eventDataOf(event)?.call_id;
	if (toolIdentityConflict(event)) {
		// 冲突快照不能在两笔并发调用之间猜测归属，两个可能的目标本次均不派发。
		for (const candidate of [event.metadata?.call_id, id]) if (typeof candidate === "string") handled.add(candidate);
		return;
	}
	if (typeof id !== "string") return;
	if (event.type === "function_call") return id;
	handled.add(id);
}

function selectCalls(events: SessionEvent[], pending: Set<string>, owner: string) {
	const calls = new Map<string, FunctionCall>();
	const handled = new Set<string>();
	for (const event of events) {
		const stoppedThread = interruptThreadOf(event);
		if (stoppedThread) {
			calls.forEach((call, id) => {
				if (call.session_thread_id === stoppedThread) handled.add(id);
			});
			continue;
		}
		const callId = requestId(event, handled);
		if (!callId || !pending.has(callId)) continue;
		const call = parseCall(event);
		if (!validRequest(call, calls.get(callId), owner)) handled.add(callId);
		else calls.set(callId, call);
	}
	return [...pending].flatMap((id) => {
		const call = calls.get(id);
		return call && !handled.has(id) ? [call] : [];
	});
}

function validRequest(
	call: FunctionCall | undefined,
	previous: FunctionCall | undefined,
	owner: string,
): call is FunctionCall {
	if (!call || (previous && !isDeepStrictEqual(comparable(previous), comparable(call)))) return false;
	if ("questions" in call) return true;
	const thread = normalizeFunctionThread(call.session_thread_id);
	// 子 Agent 只能走包装入口及自己的清单。主线程的清单、业务调用和本轮用户须属于同一主线程。
	if (thread.startsWith("sthr_")) return call.name === "kit_local_catalog" || call.name === "kit_local_call";
	return preset.has(call.name) && thread === owner;
}

type FunctionPair = { request?: SessionEvent; output?: SessionEvent; ambiguous?: boolean };

/** 分页重叠的同一快照只处理一次，不同请求或结果共用身份则不能证明来源。 */
function recordFunction(
	pairs: Map<string, FunctionPair>,
	byEvent: Map<string, FunctionPair>,
	event: SessionEvent,
	thread?: string,
) {
	if (event.type !== "function_call" && event.type !== "function_call_output") return;
	const id = eventDataOf(event)?.call_id;
	if (typeof id !== "string" || !id) return;
	const key = JSON.stringify([thread, id]);
	const pair: FunctionPair = pairs.get(key) ?? {};
	pairs.set(key, pair);
	if (event.event_id) {
		const previous = byEvent.get(event.event_id);
		if (previous && previous !== pair) {
			previous.ambiguous = true;
			pair.ambiguous = true;
		}
		byEvent.set(event.event_id, pair);
	}
	const field = event.type === "function_call" ? "request" : "output";
	if (pair[field] || (field === "request" && pair.output)) {
		if (!isDeepStrictEqual(pair[field], event)) pair.ambiguous = true;
		return;
	}
	pair[field] = event;
	return pair;
}

function successfulOutput(event: SessionEvent) {
	const data = functionData(event);
	return event.event_id && event.role === "tool" && data?.output != null && data.output !== "";
}

/** 按历史顺序在具体请求出现时固定来源，不能用随后回填的清单追认先前的请求。 */
function catalogSources(events: SessionEvent[], pending: LocalToolCall[]) {
	const targets = new Set(
		pending.filter((call) => call.name === "kit_local_call").map((call) => call.request_event_id),
	);
	if (!targets.size) return [];
	const pairs = new Map<string, FunctionPair>();
	const byEvent = new Map<string, FunctionPair>();
	const latest = new Map<string | undefined, FunctionPair>();
	const sources = new Map<string, { target: FunctionPair; catalog: FunctionPair }>();
	for (const event of events) {
		const thread = functionThreadOf(event);
		if (thread === null) continue;
		const pair = recordFunction(pairs, byEvent, event, thread);
		if (!pair) continue;
		if (event.type === "function_call") {
			const catalog = latest.get(thread);
			if (catalog && event.event_id && targets.has(event.event_id))
				sources.set(event.event_id, { target: pair, catalog });
		} else if (pair.request && eventDataOf(pair.request)?.name === "kit_local_catalog" && successfulOutput(event)) {
			latest.set(thread, pair);
		}
	}
	return [...sources].flatMap(([request_event_id, { target, catalog }]) => {
		if (
			target.ambiguous ||
			catalog.ambiguous ||
			!catalog.request ||
			catalog.request.event_id === catalog.output?.event_id
		)
			return [];
		const call = parseCall(catalog.request);
		if (call?.name !== "kit_local_catalog") return [];
		return [
			{
				request_event_id,
				catalog_request_event_id: call.request_event_id,
				catalog_call_id: call.call_id,
				...(call.session_thread_id ? { session_thread_id: call.session_thread_id } : {}),
			},
		];
	});
}

/** 仅从 Provider 当前待办与同轮的完整请求派生可执行调用。浏览器不能指定 Function 或线程目标。 */
export class LocalToolService {
	private readonly queue: FunctionOutputQueue;

	constructor(
		private readonly gateway: ProviderGateway,
		private readonly history: SessionHistoryService,
		private readonly buffers: EventBufferRegistry,
		private readonly limits: UsageLimitService,
		private readonly streams: SessionStreams,
		private readonly proof: WriteApprovalProof,
		metrics?: Metrics,
	) {
		this.queue = new FunctionOutputQueue(metrics);
	}

	interrupt(id: string, send: () => Promise<unknown> = async () => {}) {
		return this.queue.interrupt(id, send);
	}

	async list(id: string): Promise<LocalToolState> {
		const state = await this.read(id, "local");
		const pending = [];
		for (const call of state.pending) {
			if ("questions" in call) continue;
			const status = await this.limits.functionSubmission(id, call);
			if (status === "uncertain") throw new KitError("conflict", "本地工具回填结果尚不确定，请核对会话历史");
			if (!status) pending.push(call);
		}
		const protection = {
			...(state.protection && { write_protection: state.protection }),
			...(state.turnUnconfirmed && { turn_unconfirmed: true as const }),
		};
		if (!pending.length) return { mode: state.mode, pending, ...protection };
		const catalogs = catalogSources(state.events, pending);
		return {
			mode: state.mode,
			...protection,
			...targetForPending(state),
			pending,
			turn_event_id: state.turn_event_id,
			...(catalogs.length ? { catalogs } : {}),
		};
	}

	async listClarifications(id: string) {
		const { pending } = await this.read(id, "clarification");
		const calls: ClarificationCall[] = [];
		for (const call of pending) {
			if (!("questions" in call)) continue;
			const status = await this.limits.functionSubmission(id, call);
			if (status === "uncertain") throw new KitError("conflict", "澄清答案是否送达尚未确认，请核对会话历史");
			if (!status) {
				const { name: _name, ...item } = call;
				calls.push(item);
			}
		}
		return { pending: calls };
	}

	private async read(id: string, kind: "local" | "clarification", attempt?: FunctionSubmission) {
		const initial = await this.gateway.getLocalTools(id);
		const state: FunctionSnapshot = {
			mode: initial.mode,
			protection: initial.writeProtection,

			pending: [],
			events: [],
		};
		if (attempt) attempt.observation = { pending_count_before: initial.pendingIds.length };
		const supported = kind === "local" ? initial.mode === "preset" : initial.clarification;
		if (!supported) return state;
		if (!initial.requiresAction || !initial.pendingIds.length) {
			if (initial.status === "running" || initial.status === "rescheduling" || initial.requiresAction)
				state.transient = "detail_changed";
			return state;
		}
		return this.streams.readWithExistingStream(id, async () => {
			// 水合只负责补全实时缓存，派发前仍独立核对分页历史、最新详情与缓存世代。
			const buffer = this.buffers.get(id);
			const registry = buffer ? this.buffers : createEventBufferRegistry();
			const epoch = buffer?.epoch;
			const before = buffer?.sequence;
			const { events, latestStatus } = await this.history.readApprovalSnapshot(id, registry);
			const detail = await this.gateway.getLocalTools(id);
			if (attempt)
				attempt.observation = {
					pending_count_before: initial.pendingIds.length,
					pending_count_after: detail.pendingIds.length,
					buffer_sequence_before: before,
					buffer_sequence_after: this.buffers.get(id)?.sequence,
				};
			state.events = events;
			state.pendingIds = detail.pendingIds;
			const current = currentCalls(events, latestStatus, detail, kind);
			if (kind === "local" && current?.pending.some((call) => !("questions" in call)))
				await this.readScope(id, current, state, buffer?.events, attempt);
			const changed = buffer !== this.buffers.get(id) || epoch !== buffer?.epoch || before !== buffer?.sequence;
			state.transient = snapshotChange(changed, initial, detail, events, buffer?.events ?? []) ?? state.transient;
			if (!current) {
				state.interrupted = events.findLast(boundary)?.type === "interrupt";
				state.transient ??= "history_behind";
				return state;
			}
			state.turn_event_id = current.turn_event_id;
			if (state.transient && !attempt) return state;
			state.pending = current.pending.filter((call) => "questions" in call === (kind === "clarification"));
			return state;
		});
	}

	private async readScope(
		id: string,
		current: NonNullable<ReturnType<typeof currentCalls>>,
		state: FunctionSnapshot,
		live?: SessionEvent[],
		attempt?: FunctionSubmission,
	) {
		const turn = current.turn_event_id;
		const original = live?.findLast((event) => event.event_id === turn);
		if (current.readsOnly && (!original || !writeScope([original]))) return;
		// 未投递和已撤回的消息不改变当前轮。已投递但无法核对归属时，明确提示停止后重新发起。
		if (this.proof.ambiguousInbox(state.events) || this.proof.ambiguousInbox(live ?? [])) {
			attempt?.stop("target_changed");
			state.turnUnconfirmed = true;
			state.transient = "history_behind";
			return;
		}
		state.scope = writeScope(state.events);
		// SSE 可能只回放了尾部状态。只比对同一轮已收到的主消息，旧轮不能阻止新任务。
		if (state.scope?.target.source === "inferred") {
			if (!(await this.proof.verifiedLocal(id, state.events, original))) state.transient = "history_behind";
		} else if (original && writeScope([original])?.target.source === "inferred") state.transient = "history_behind";
	}

	async submit(id: string, output: LocalToolOutput, authorize: () => Promise<void>) {
		return this.submitCall(id, output, "local", () => output, authorize);
	}

	submitClarification(id: string, response: ClarificationResponse, authorize: () => Promise<void>) {
		return this.submitCall(
			id,
			response,
			"clarification",
			(call) => {
				if (!("questions" in call)) throw new KitError("conflict", "澄清请求已失效");
				const result = clarificationResult(call, response);
				if (!result) throw new KitError("invalid_request", "答案与澄清问题不匹配");
				return {
					request_event_id: call.request_event_id,
					call_id: call.call_id,
					...(call.session_thread_id ? { session_thread_id: call.session_thread_id } : {}),
					is_error: false,
					output: JSON.stringify(result),
				};
			},
			authorize,
		);
	}

	private async match(id: string, target: Target, attempt: FunctionSubmission): Promise<FunctionCall> {
		const { identity, kind } = target;
		for (;;) {
			attempt.checkActive();
			const state = await this.read(id, kind, attempt);
			attempt.checkActive();
			if (state.interrupted) attempt.stop("interrupted");
			const call = state.pending.find(
				(c) => c.call_id === identity.call_id && c.request_event_id === identity.request_event_id,
			);
			if (call) this.checkTarget(target, { turn: state.turn_event_id, call }, attempt);
			const retry = state.transient ?? (!call && this.missingHistory(state, identity) ? "history_behind" : undefined);
			if (retry) {
				await attempt.waitForSnapshot(retry);
				continue;
			}
			if (call) {
				this.checkInferredResult(target, call, state, attempt);
				return call;
			}
			const answered = state.events.some(
				(e) => e.type === "function_call_output" && eventDataOf(e)?.call_id === identity.call_id,
			);
			return attempt.stop(answered ? "already_completed" : "target_gone");
		}
	}

	private checkInferredResult(
		target: Target,
		call: FunctionCall,
		state: FunctionSnapshot,
		attempt: FunctionSubmission,
	) {
		if (!("output" in target.identity) || target.identity.is_error || "questions" in call) return;
		this.checkDirectResult(call, target.identity.output);
		const scope = state.scope;
		const inferred = scope?.target ?? null;
		if (target.inferred !== undefined && !isDeepStrictEqual(target.inferred, inferred)) attempt.stop("target_changed");
		target.inferred = inferred;
		if (!scope) return;
		if (!state.protection || (scope.target.location === "cloud" && state.protection !== "approval"))
			attempt.stop("target_changed");
		if (!validProtectedOutput(scope, call, target.identity.output))
			throw new KitError("forbidden", "本机工具结果与本轮写入位置不符");
	}

	private checkDirectResult(call: LocalToolCall, output: string) {
		if (call.name === "kit_local_call" && !isLocalExtension(call.arguments.name))
			throw new KitError("forbidden", "独立本机工具不能通过清单转发");
		if (call.name === "kit_local_catalog") {
			const tools = parseToolArguments(output)?.tools;
			if (
				!Array.isArray(tools) ||
				tools.some((t) => !isLocalExtension(LocalToolDefinitionSchema.safeParse(t).data?.name))
			)
				throw new KitError("forbidden", "本机清单与独立工具声明冲突");
		}
	}

	private missingHistory(state: FunctionSnapshot, identity: Identity) {
		// 详情仍有原调用而分页尚无其身份。已出现不同请求、输出或当前轮不匹配均不能据此追认。
		return (
			state.pendingIds?.includes(identity.call_id) &&
			!state.events.some(
				(e) => e.event_id === identity.request_event_id || eventDataOf(e)?.call_id === identity.call_id,
			)
		);
	}

	private checkTarget(target: Target, current: Match, attempt: FunctionSubmission) {
		if (
			target.kind === "local" &&
			normalizeFunctionThread(current.call.session_thread_id) !==
				normalizeFunctionThread(target.identity.session_thread_id)
		)
			attempt.stop("target_changed");
		if (
			target.original &&
			(current.turn !== target.original.turn ||
				!isDeepStrictEqual(comparable(current.call), comparable(target.original.call)))
		)
			attempt.stop("target_changed");
		target.original ??= current;
	}

	private async submitCall(
		id: string,
		identity: Identity | LocalToolOutput,
		kind: "local" | "clarification",
		build: (call: FunctionCall) => LocalToolOutput,
		authorize: () => Promise<void>,
	) {
		const key = JSON.stringify([id, identity.request_event_id, identity.call_id]);
		return this.queue.run(id, key, kind, (attempt) =>
			this.streams.use(id, async () => {
				const target: Target = { identity, kind };
				attempt.phase = "match";
				const call = await this.match(id, target, attempt);
				const previous = await this.limits.functionSubmission(id, call);
				if (previous) attempt.stop(previous === "accepted" || previous === "settled" ? "already_completed" : "unknown");
				const output = build(call);
				attempt.phase = "admission";
				const recheck = async () => {
					await this.match(id, target, attempt);
					await authorize();
					attempt.checkActive();
					attempt.phase = "before_send";
				};
				return this.limits.runFunctionOutput(
					id,
					output,
					() => attempt.send(() => this.gateway.sendFunctionOutput(id, output)),
					recheck,
				);
			}),
		);
	}
}
