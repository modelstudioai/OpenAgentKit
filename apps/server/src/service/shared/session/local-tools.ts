import { isDeepStrictEqual } from "node:util";
import {
	ClarificationArgumentsSchema,
	type ClarificationCall,
	type ClarificationResponse,
	clarificationFunctionName,
	clarificationResult,
	eventDataOf,
	interruptThreadOf,
	KitError,
	kitLocalFunctions,
	type LocalToolCall,
	LocalToolCallSchema,
	type LocalToolOutput,
	type LocalToolState,
	type SessionEvent,
	sessionStatusOf,
	stopReasonOf,
	threadIdOf,
} from "@openagentkit/sdk/protocol";
import type { GatewayLocalTools, ProviderGateway } from "../../../gateway/types.ts";
import { createEventBufferRegistry, type EventBufferRegistry } from "../../../utils/event-buffer.ts";
import type { UsageLimitService } from "../usage/usage-limits.ts";
import type { SessionHistoryService } from "./session-history.ts";
import type { SessionStreams } from "./session-streams.ts";

const preset = new Set(kitLocalFunctions().map((tool) => tool.name));

type FunctionCall =
	| LocalToolCall
	| (Omit<LocalToolCall, "name" | "arguments"> & {
			name: typeof clarificationFunctionName;
			questions: ClarificationCall["questions"];
	  });

function parseArguments(value: unknown): unknown {
	if (typeof value !== "string") return value;
	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
}

function parseCall(event: SessionEvent): FunctionCall | undefined {
	if (!event.event_id || event.type !== "function_call" || event.role !== "assistant") return;
	if (event.metadata?.event_status === "in_progress") return;
	const data = eventDataOf(event);
	if (!data || typeof data.call_id !== "string" || !data.call_id) return;
	const { session_thread_id, thread_id } = event.metadata ?? {};
	if (thread_id != null && session_thread_id != null && thread_id !== session_thread_id) return;
	const thread = thread_id ?? session_thread_id;
	if (thread != null && (typeof thread !== "string" || !thread)) return;
	const identity = {
		request_event_id: event.event_id,
		call_id: data.call_id,
		...(typeof thread === "string" ? { session_thread_id: thread } : {}),
	};
	const args = parseArguments(data.arguments);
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
	(event.type === "message" && event.role === "user" && !threadIdOf(event));

/** 实时已收到新用户轮、停止或回填，历史还未追上时不投递旧请求。 */
function consistent(history: SessionEvent[], live: SessionEvent[]) {
	const byId = new Map(history.map((event) => [event.event_id, event]));
	for (const event of live) {
		if (!boundary(event) && !["interrupt", "function_call", "function_call_output"].includes(event.type)) continue;
		const found = event.event_id && byId.get(event.event_id);
		if (!found || event.type !== found.type) return false;
		if (event.type === "interrupt" && interruptThreadOf(event) !== interruptThreadOf(found)) return false;
		if (event.type === "function_call" && !isDeepStrictEqual(parseCall(event), parseCall(found))) return false;
	}
	return true;
}

function currentCalls(events: SessionEvent[], status: SessionEvent | undefined, current: GatewayLocalTools) {
	if (!status || sessionStatusOf(status) !== "idle" || !current.requiresAction || current.status !== "idle") return [];
	const reason = stopReasonOf(status);
	if (reason?.type !== "requires_action" || !Array.isArray(reason.pending_function_call_ids)) return [];
	const ids = new Set(reason.pending_function_call_ids);
	const pending = new Set(current.pendingIds.filter((id) => ids.has(id)));
	const start = events.findLastIndex(boundary);
	if (start < 0 || events[start]?.type === "interrupt") return [];
	return selectCalls(events.slice(start + 1), pending);
}

function selectCalls(events: SessionEvent[], pending: Set<string>) {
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
		const callId = eventDataOf(event)?.call_id;
		if (typeof callId !== "string" || !pending.has(callId)) continue;
		if (event.type === "function_call_output") handled.add(callId);
		if (event.type !== "function_call") continue;
		const call = parseCall(event);
		if (!validRequest(call, calls.get(callId))) handled.add(callId);
		else calls.set(callId, call);
	}
	return [...pending].flatMap((id) => {
		const call = calls.get(id);
		return call && !handled.has(id) ? [call] : [];
	});
}

function validRequest(call: FunctionCall | undefined, previous: FunctionCall | undefined): call is FunctionCall {
	return !!call && (preset.has(call.name) || "questions" in call) && (!previous || isDeepStrictEqual(previous, call));
}

/** 仅从 Provider 当前待办与同轮的完整请求派生可执行调用。浏览器不能指定 Function 或线程目标。 */
export class LocalToolService {
	private readonly sending = new Set<string>();

	constructor(
		private readonly gateway: ProviderGateway,
		private readonly history: SessionHistoryService,
		private readonly buffers: EventBufferRegistry,
		private readonly limits: UsageLimitService,
		private readonly streams: SessionStreams,
	) {}

	async list(id: string): Promise<LocalToolState> {
		const state = await this.read(id, "local");
		const pending = [];
		for (const call of state.pending) {
			if ("questions" in call) continue;
			const status = await this.limits.functionSubmission(id, call);
			if (status === "uncertain") throw new KitError("conflict", "本地工具回填结果尚不确定，请核对会话历史");
			if (!status) pending.push(call);
		}
		return { ...state, pending };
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

	private async read(id: string, kind: "local" | "clarification") {
		const initial = await this.gateway.getLocalTools(id);
		const state = { mode: initial.mode, pending: [] as FunctionCall[] };
		const supported = kind === "local" ? initial.mode === "preset" : initial.clarification;
		if (!supported || !initial.requiresAction || !initial.pendingIds.length) return state;
		return this.streams.readWithExistingStream(id, async () => {
			// 水合只负责补全实时缓存，派发前仍独立核对分页历史、最新详情与缓存世代。
			const buffer = this.buffers.get(id);
			const registry = buffer ? this.buffers : createEventBufferRegistry();
			const epoch = buffer?.epoch;
			const before = buffer?.sequence;
			const { events, latestStatus } = await this.history.readApprovalSnapshot(id, registry);
			const detail = await this.gateway.getLocalTools(id);
			if (buffer !== this.buffers.get(id) || epoch !== buffer?.epoch || before !== buffer?.sequence) return state;
			if (!isDeepStrictEqual(initial, detail) || !consistent(events, buffer?.events ?? [])) return state;
			state.pending = currentCalls(events, latestStatus, detail).filter(
				(call) => "questions" in call === (kind === "clarification"),
			);
			return state;
		});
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

	private async submitCall(
		id: string,
		identity: Pick<LocalToolOutput, "request_event_id" | "call_id" | "session_thread_id">,
		kind: "local" | "clarification",
		build: (call: FunctionCall) => LocalToolOutput,
		authorize: () => Promise<void>,
	) {
		const key = JSON.stringify([id, identity.request_event_id, identity.call_id]);
		if (this.sending.has(key)) throw new KitError("conflict", "该调用正在回填");
		this.sending.add(key);
		try {
			const match = async () => {
				const state = await this.read(id, kind);
				return state.pending.find(
					(call) =>
						call.call_id === identity.call_id &&
						call.request_event_id === identity.request_event_id &&
						(kind === "clarification" || call.session_thread_id === identity.session_thread_id),
				);
			};
			const call = await match();
			if (!call) throw new KitError("conflict", "调用已处理或待办已变化");
			const output = build(call);
			const recheck = async () => {
				if (!isDeepStrictEqual(await match(), call)) throw new KitError("conflict", "调用已失效，请重新核对");
				await authorize();
			};
			return await this.limits.runFunctionOutput(
				id,
				output,
				() => this.gateway.sendFunctionOutput(id, output),
				recheck,
			);
		} finally {
			this.sending.delete(key);
		}
	}
}
