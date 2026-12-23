import { isDeepStrictEqual } from "node:util";
import {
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

function parseCall(event: SessionEvent): LocalToolCall | undefined {
	const data = eventDataOf(event);
	if (!event.event_id || event.type !== "function_call" || event.role !== "assistant" || !data) return;
	if (event.metadata?.event_status === "in_progress") return;
	let args = data.arguments;
	if (typeof args === "string") {
		try {
			args = JSON.parse(args);
		} catch {
			return;
		}
	}
	const { session_thread_id, thread_id } = event.metadata ?? {};
	if (thread_id != null && session_thread_id != null && thread_id !== session_thread_id) return;
	const thread = thread_id ?? session_thread_id;
	const result = LocalToolCallSchema.safeParse({
		request_event_id: event.event_id,
		call_id: data.call_id,
		name: data.name,
		arguments: args,
		...(thread != null ? { session_thread_id: thread } : {}),
	});
	return result.success ? result.data : undefined;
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
	const calls = new Map<string, LocalToolCall>();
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

function validRequest(call: LocalToolCall | undefined, previous: LocalToolCall | undefined): call is LocalToolCall {
	return !!call && preset.has(call.name) && (!previous || isDeepStrictEqual(previous, call));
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
		const state = await this.read(id);
		const pending = [];
		for (const call of state.pending) {
			const status = await this.limits.functionSubmission(id, call);
			if (status === "uncertain") throw new KitError("conflict", "本地工具回填结果尚不确定，请核对会话历史");
			if (!status) pending.push(call);
		}
		return { ...state, pending };
	}

	private async read(id: string): Promise<LocalToolState> {
		const initial = await this.gateway.getLocalTools(id);
		const state: LocalToolState = { mode: initial.mode, pending: [] };
		if (initial.mode !== "preset" || !initial.requiresAction || !initial.pendingIds.length) return state;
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
			state.pending = currentCalls(events, latestStatus, detail);
			return state;
		});
	}

	async submit(id: string, output: LocalToolOutput, authorize: () => Promise<void>) {
		const key = JSON.stringify([id, output.request_event_id, output.call_id]);
		if (this.sending.has(key)) throw new KitError("conflict", "该调用正在回填");
		this.sending.add(key);
		try {
			const match = async () => {
				const state = await this.read(id);
				return state.pending.find(
					(call) =>
						call.call_id === output.call_id &&
						call.request_event_id === output.request_event_id &&
						call.session_thread_id === output.session_thread_id,
				);
			};
			const call = await match();
			if (!call) throw new KitError("conflict", "本地调用已处理或待办已变化");
			const recheck = async () => {
				if (!isDeepStrictEqual(await match(), call)) throw new KitError("conflict", "本地调用已失效，请重新核对");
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
