import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { eventDataOf, KitError, type SessionEvent, sessionStatusOf, stopReasonOf } from "@openagentkit/sdk/protocol";
import type { AgentsChatGateway, AgentsFunctionCall } from "../gateway/agents-chat.ts";
import type { ProviderGateway } from "../gateway/types.ts";
import type { AgentsToolResultStore } from "../store/agents-tool-results.ts";
import type { SessionIndex } from "../store/sessions.ts";
import { type bindTools, providerResult } from "./agents-local-file-tool.ts";
import { toolResultKey } from "./agents-local-tool-result.ts";
import type { LocalWorkspaces } from "./local-workspaces.ts";
import type { createSessionMutations } from "./session-mutations.ts";

const aliases = new Map([
	["local_ls", "ls"], // 仅由已有 MA 会话的登记名单恢复。
	["local_glob", "glob"],
	["local_grep", "grep"],
	["local_read", "read"],
	["local_write", "write"],
	["local_edit", "edit"],
	["local_bash", "bash"],
]);
type Actions = NonNullable<ProviderGateway["maLocalActions"]>;
type StreamOptions = NonNullable<Parameters<ProviderGateway["streamEvents"]>[1]>;
type MaGateway = Pick<ProviderGateway, "maLocalActions" | "streamEvents">;
type SessionBinding = Pick<
	NonNullable<Awaited<ReturnType<SessionIndex["get"]>>>,
	"session_api" | "purpose" | "agent_slug" | "subject_id" | "ma_local_tools"
>;
type PendingState = Awaited<ReturnType<Actions["readState"]>>;
interface LocalCall {
	id: string;
	alias: string;
	tool: string;
	args: unknown;
	eventId: string;
}

function isRoot(event: SessionEvent) {
	const data = eventDataOf(event);
	const meta = event.metadata;
	// 原生 thread_id 表示事件归属；session_thread_id 可以是该事件引用的目标线程。
	const owner = meta?.thread_id ?? data?.thread_id ?? meta?.session_thread_id ?? data?.session_thread_id;
	return (
		meta?.subagent_id == null &&
		data?.subagent_id == null &&
		(owner == null || (typeof owner === "string" && /^thrd_.+/.test(owner)))
	);
}

function parseCall(event: SessionEvent, id: string): LocalCall | undefined {
	const data = eventDataOf(event);
	const alias = data?.name ?? event.metadata?.tool_name;
	const tool = typeof alias === "string" ? aliases.get(alias) : undefined;
	const status = event.metadata?.event_status;
	if (
		typeof alias !== "string" ||
		!tool ||
		!event.event_id ||
		(event.role !== undefined && event.role !== "assistant") ||
		(status != null && status !== "completed") ||
		(data?.name !== undefined && event.metadata?.tool_name !== undefined && data.name !== event.metadata.tool_name) ||
		(data?.call_id !== undefined && event.metadata?.call_id !== undefined && data.call_id !== event.metadata.call_id)
	)
		return;
	// SDK 的展示投影可以合成 tool_input，只有原始 data 块能证明模型提交了参数。
	if (!data || !Object.hasOwn(data, "arguments") || data.arguments === undefined) return;
	let args = data.arguments;
	if (typeof args === "string") {
		try {
			args = JSON.parse(args);
		} catch {
			/* 参数校验会将无效 JSON 文本映射为 invalid_arguments。 */
		}
	}
	return { id, alias, tool, args, eventId: event.event_id };
}

const otherCallEvents = new Set([
	"function_call_output",
	"tool_approval_request",
	"tool_approval_response",
	"tool_call",
	"mcp_call",
	"mcp_call_output",
	"tool_call_output",
]);
const terminalStatuses = new Set(["idle", "failed", "terminated", "archived", "stopped", "completed"]);

function isTurnEnd(event: SessionEvent) {
	return terminalStatuses.has(sessionStatusOf(event) ?? "") && stopReasonOf(event)?.type !== "requires_action";
}

function pendingId(event: SessionEvent, pending?: ReadonlySet<string>) {
	const id = eventDataOf(event)?.call_id ?? event.metadata?.call_id;
	return typeof id === "string" && (!pending || pending.has(id)) ? id : undefined;
}

function sameCall(previous: LocalCall, incoming: LocalCall) {
	return (
		previous.eventId === incoming.eventId &&
		previous.alias === incoming.alias &&
		JSON.stringify(previous.args) === JSON.stringify(incoming.args)
	);
}

function currentTurnCalls(pending?: ReadonlySet<string>) {
	const calls = new Map<string, LocalCall>();
	const blocked = new Set<string>();
	const missing = new Set(pending);
	let inTurn = false;
	let waitingIds: string[] = [];
	function record(event: SessionEvent, id: string) {
		if (otherCallEvents.has(event.type)) blocked.add(id);
		if (event.type !== "function_call") return;
		if (event.metadata?.event_status === "in_progress") {
			calls.delete(id);
			missing.add(id);
			return;
		}
		const call = parseCall(event, id);
		if (!call) {
			blocked.add(id);
			return;
		}
		const old = calls.get(id);
		if (old && !sameCall(old, call)) blocked.add(id);
		calls.set(id, call);
	}
	function observeStatus(event: SessionEvent) {
		waitingIds = notifiedCalls(event);
		if (isTurnEnd(event)) {
			inTurn = false;
			calls.clear();
		}
	}
	function observe(event: SessionEvent) {
		const id = pendingId(event, pending);
		if (id) missing.delete(id);
		if (!isRoot(event)) {
			if (id) blocked.add(id);
			return;
		}
		if (event.type === "message" && event.role === "user") {
			inTurn = Boolean(event.event_id);
			calls.clear();
			blocked.clear();
			waitingIds = [];
			return;
		}
		if (event.type === "session_status") observeStatus(event);
		if (inTurn && id) record(event, id);
	}
	return {
		observe,
		result: () => ({ calls: [...calls.values()].filter((call) => !blocked.has(call.id)), missing, waitingIds }),
	};
}

/** 只保留最近主线程用户消息之后、仍在上游待处理名单内的函数。 */
async function latestPendingCalls(
	actions: Actions,
	sessionId: string,
	pending: Set<string> | undefined,
	signal: AbortSignal,
) {
	const turn = currentTurnCalls(pending);
	const cursors = new Set<string>();
	let pageToken: string | undefined;
	do {
		signal.throwIfAborted();
		const page = await actions.listEvents(sessionId, { limit: 100, pageToken, signal });
		for (const event of page.events) turn.observe(event);
		pageToken = page.next_page_token ?? undefined;
		if (pageToken && cursors.has(pageToken)) throw new KitError("provider_error", "原生会话历史分页游标重复");
		if (pageToken) cursors.add(pageToken);
	} while (pageToken);
	return turn.result();
}

function notifiedCalls(event?: SessionEvent): string[] {
	if (!event) return [];
	const reason = stopReasonOf(event);
	const ids = reason?.pending_function_call_ids ?? reason?.pending_call_ids;
	return reason?.type === "requires_action" && Array.isArray(ids)
		? ids.filter((id): id is string => typeof id === "string")
		: [];
}

function needsActionCheck(event: SessionEvent) {
	return (
		isRoot(event) &&
		(event.type === "function_call" ||
			(event.type === "session_status" && stopReasonOf(event)?.type === "requires_action"))
	);
}
const denied = { output: "[permission_denied] 当前成员未授权此本地工具", isError: true };

function receiptKey(sessionId: string, callId: string) {
	return createHash("sha256")
		.update(JSON.stringify(["ma", sessionId, callId]))
		.digest("hex");
}

function pendingCall(state: PendingState, call: LocalCall, batch: string | undefined) {
	return state.batchId === batch && state.pendingCallIds.includes(call.id) && state.registered.includes(call.alias);
}

type BindingIndex = { get(id: string): Promise<SessionBinding | null> };
function hasLocalTool(local: SessionBinding | null, name: string): local is SessionBinding {
	return local?.session_api === "ma" && local.purpose === "experience" && local.ma_local_tools.includes(name);
}

function registeredKey(sessionId: string, call: LocalCall) {
	return call.tool === "bash" ? toolResultKey(sessionId, shellAction(sessionId, call)) : receiptKey(sessionId, call.id);
}

function changesFile(call: LocalCall) {
	return call.tool === "write" || call.tool === "edit";
}

function samePermission(
	granted: ReturnType<typeof bindTools> | undefined,
	original: ReturnType<typeof bindTools> | undefined,
	call: LocalCall,
) {
	return (
		granted?.supports(call.tool) &&
		granted.root === original?.root &&
		(!changesFile(call) || isDeepStrictEqual(granted.writableRoots, original?.writableRoots))
	);
}

type ShellGateway = Pick<AgentsChatGateway, "readRequiredActions" | "postToolResult">;

function shellAction(sessionId: string, call: LocalCall): AgentsFunctionCall {
	// 原生 MA 通过 call_id 关联结果；仅为宿主的审批与去重合同生成稳定标识。
	return {
		type: "function_call",
		name: call.alias,
		turn_id: receiptKey(sessionId, call.id),
		call_id: call.id,
		arguments: call.args,
	};
}

export function createMaBashGateway(
	legacy: Pick<MaGateway, "maLocalActions">,
	index: BindingIndex,
	memberActive?: (memberId: string) => Promise<boolean>,
): ShellGateway {
	async function readRequiredActions(sessionId: string, signal: AbortSignal) {
		const local = await index.get(sessionId);
		const actions = legacy.maLocalActions;
		const calls: AgentsFunctionCall[] = [];
		const registered = new Set<string>();
		const localTools = new Set<string>();
		const snapshot = { calls, registered, localTools, explicitLocalTools: true };
		if (!actions || !hasLocalTool(local, "local_bash") || (memberActive && !(await memberActive(local.subject_id))))
			return snapshot;
		localTools.add("local_bash");
		const state = await actions.readState(sessionId, signal);
		if (!state.registered.includes("local_bash") || !state.pendingCallIds.length) return snapshot;
		registered.add("local_bash");
		const pending = await latestPendingCalls(actions, sessionId, new Set(state.pendingCallIds), signal);
		for (const call of pending.calls) {
			if (call.alias !== "local_bash") continue;
			calls.push(shellAction(sessionId, call));
		}
		return snapshot;
	}
	return {
		readRequiredActions,
		async postToolResult(sessionId, call, result) {
			const signal = AbortSignal.timeout(15_000);
			const snapshot = await readRequiredActions(sessionId, signal);
			if (!snapshot.calls.some((item) => isDeepStrictEqual(item, call)))
				throw new KitError("conflict", "本机命令调用已过期或授权已变更");
			await legacy.maLocalActions!.postResult(
				sessionId,
				call.call_id,
				result.success ? { output: result.output, isError: false } : { output: result.error, isError: true },
				signal,
			);
		},
	};
}

export function createMaLocalFileRuntime({
	legacy,
	index,
	results,
	mutations,
	resolveTools,
	memberActive,
	localWorkspaces,
	validateBash,
}: {
	localWorkspaces?: Pick<LocalWorkspaces, "execute">;
	legacy: MaGateway;
	index: BindingIndex;
	results: AgentsToolResultStore;
	mutations: Pick<ReturnType<typeof createSessionMutations>, "run">;
	memberActive?(memberId: string): Promise<boolean>;
	validateBash?(sessionId: string, memberId: string, slug: string, signal: AbortSignal): Promise<void>;
	resolveTools(slug: string, memberId: string): ReturnType<typeof bindTools> | undefined;
}) {
	async function currentTools(local: SessionBinding) {
		if (memberActive && !(await memberActive(local.subject_id))) return;
		return resolveTools(local.agent_slug, local.subject_id);
	}
	async function executeFile(
		sessionId: string,
		tools: ReturnType<typeof bindTools> | undefined,
		call: LocalCall,
		signal: AbortSignal,
	) {
		if (!tools?.supports(call.tool)) return denied;
		const input = { name: call.tool, arguments: call.args, signal };
		const output = providerResult(
			await (localWorkspaces ? localWorkspaces.execute(sessionId, tools, input) : tools.execute(input)),
			changesFile(call) ? call.alias : undefined,
		);
		signal.throwIfAborted();
		return output.success ? { output: output.output, isError: false } : { output: output.error, isError: true };
	}
	// 读取可在断流后重试。变更需要再次核对当前回合的实际参数，并在执行前持久占位。
	async function reserveMutation(sessionId: string, actions: Actions, call: LocalCall, signal: AbortSignal) {
		if (!changesFile(call)) return signal;
		const pending = await latestPendingCalls(actions, sessionId, new Set([call.id]), signal);
		if (!pending.calls.some((item) => sameCall(item, call))) return;
		signal.throwIfAborted();
		if (await results.claim(sessionId, receiptKey(sessionId, call.id))) return AbortSignal.timeout(15_000);
	}

	async function beginFile(
		sessionId: string,
		actions: Actions,
		call: LocalCall,
		batch: string | undefined,
		signal: AbortSignal,
	) {
		signal.throwIfAborted();
		if (!pendingCall(await actions.readState(sessionId, signal), call, batch)) return;
		const local = await index.get(sessionId);
		if (!hasLocalTool(local, call.alias)) return;
		const tools = await currentTools(local);
		const key = receiptKey(sessionId, call.id);
		if (await results.has(sessionId, key)) return;
		signal.throwIfAborted();
		const delivery = await reserveMutation(sessionId, actions, call, signal);
		if (delivery) return { local, tools, key, delivery };
	}

	async function fulfill(
		sessionId: string,
		actions: Actions,
		call: LocalCall,
		batch: string | undefined,
		signal: AbortSignal,
	) {
		const reservation = await beginFile(sessionId, actions, call, batch, signal);
		if (!reservation) return false;
		const { local, tools, key, delivery } = reservation;
		const granted = changesFile(call) ? await currentTools(local) : tools;
		const result = await executeFile(
			sessionId,
			samePermission(granted, tools, call) ? granted : undefined,
			call,
			delivery,
		);
		if (!pendingCall(await actions.readState(sessionId, delivery), call, batch)) return false;
		const finalTools = await currentTools(local);
		delivery.throwIfAborted();
		// 读取取消可重试；只有即将向上游交付时才持久占位，回执不明后只查询。
		if (!changesFile(call) && !(await results.claim(sessionId, key))) return false;
		await actions.postResult(
			sessionId,
			call.id,
			samePermission(finalTools, tools, call) ? result : denied,
			AbortSignal.timeout(15_000),
		);
		return true;
	}

	async function reconcileBash(
		sessionId: string,
		calls: LocalCall[],
		actions: Actions,
		signal: AbortSignal,
		delivered: Set<string>,
	) {
		if (!validateBash || !calls.length) return;
		const local = await index.get(sessionId);
		if (!hasLocalTool(local, "local_bash")) return;
		await validateBash(sessionId, local.subject_id, local.agent_slug, signal);
		const current = await actions.readState(sessionId, signal);
		for (const call of calls) {
			if (!current.pendingCallIds.includes(call.id) && (await results.has(sessionId, registeredKey(sessionId, call))))
				delivered.add(call.id);
		}
	}

	async function fulfillBatch(
		sessionId: string,
		state: PendingState,
		actions: Actions,
		signal: AbortSignal,
		delivered: Set<string>,
	) {
		const pending = new Set(state.pendingCallIds);
		const { calls, missing } = await latestPendingCalls(actions, sessionId, pending, signal);
		if (state.registered.includes("local_bash")) {
			await reconcileBash(
				sessionId,
				calls.filter((call) => call.tool === "bash"),
				actions,
				signal,
				delivered,
			);
		}
		for (const call of calls) {
			if (call.tool === "bash" || !state.registered.includes(call.alias)) continue;
			const posted = await mutations.run(sessionId, () => fulfill(sessionId, actions, call, state.batchId, signal));
			if (posted) delivered.add(call.id);
		}
		return missing.size > 0;
	}

	// 没有当前详情授权时只查询。通知或持久历史能标识仍未答复的本机调用时，
	// 让重连继续对账；普通旧历史或人工审批永远不能单独授权读取。
	async function historyLag(
		actions: Actions,
		sessionId: string,
		registered: string[],
		notified: string[],
		signal: AbortSignal,
	) {
		const ids = notified.length ? new Set(notified) : undefined;
		const { calls, missing, waitingIds } = await latestPendingCalls(actions, sessionId, ids, signal);
		const local = await index.get(sessionId);
		const candidates = calls.filter(
			(call) => registered.includes(call.alias) && local?.ma_local_tools.includes(call.alias),
		);
		for (const call of candidates) {
			if (!ids && waitingIds.length && !waitingIds.includes(call.id)) continue;
			const key = registeredKey(sessionId, call);
			if (!(await results.has(sessionId, key))) return "pending";
		}
		return missing.size ? "possible" : "done";
	}

	async function reconcile(
		sessionId: string,
		actions: Actions,
		signal: AbortSignal,
		resumed?: StreamOptions["onLocalActionResumed"],
		waiting?: SessionEvent,
	) {
		const delivered = new Set<string>();
		const notified = notifiedCalls(waiting);
		async function lookup() {
			const state = await actions.readState(sessionId, signal);
			if (!state.pendingCallIds.length && state.hasPendingApprovals) return "done";
			if (!state.pendingCallIds.length) return historyLag(actions, sessionId, state.registered, notified, signal);
			const missing = await fulfillBatch(sessionId, state, actions, signal, delivered);
			if (!state.hasPendingApprovals && state.pendingCallIds.every((id) => delivered.has(id)))
				resumed?.(state.pendingCallIds);
			return missing ? "pending" : "done";
		}
		// 最后一次仍缺少可信证据时由共享流报可重试错误；新订阅 ready 后会再次查询。
		for (const wait of [75, 200, 500, 1000, 2000, 0]) {
			const lag = await lookup();
			if (lag === "done") return;
			if (!wait) {
				if (lag === "possible") return;
				throw new KitError("provider_error", "原生会话待处理事件尚未同步，请重新连接", { retryable: true });
			}
			await delay(wait, undefined, { signal });
		}
	}

	return {
		async *stream(sessionId: string, options: StreamOptions = {}): AsyncGenerator<SessionEvent> {
			const actions = legacy.maLocalActions;
			if (!actions) {
				yield* legacy.streamEvents(sessionId, options);
				return;
			}
			const controller = new AbortController();
			const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
			let readyCheck: Promise<void> = Promise.resolve();
			const onReady = () => {
				options.onReady?.();
				readyCheck = reconcile(sessionId, actions, signal, options.onLocalActionResumed).catch((error: unknown) =>
					controller.abort(error),
				);
			};
			try {
				for await (const event of legacy.streamEvents(sessionId, { ...options, signal, onReady })) {
					await readyCheck;
					signal.throwIfAborted();
					if (needsActionCheck(event)) await reconcile(sessionId, actions, signal, options.onLocalActionResumed, event);
					yield event;
				}
				await readyCheck;
				signal.throwIfAborted();
			} catch (error) {
				signal.throwIfAborted();
				throw error;
			} finally {
				controller.abort();
				await readyCheck;
			}
		},
	};
}
