import {
	KitError,
	type LocalWorkspaceSelection,
	type SessionEvent,
	sessionStatusOf,
	stopReasonOf,
	type ToolApprovalsResponse,
} from "@openagentkit/sdk/protocol";
import type { AgentsChatRequests } from "../store/agents-chat-requests.ts";
import type { AgentsSessionStartStore } from "../store/agents-session-starts.ts";
import type { SessionIndex } from "../store/sessions.ts";
import type { AgentsChatGateway } from "./agents-chat.ts";
import { agentsTurnEnded, toAgentsTurnEvent } from "./agents-chat-events.ts";
import type { AgentsSessionTools } from "./agents-chat-tools.ts";
import { GatewaySendRejectedError } from "./send-rejection.ts";
import type { GatewaySessionInfo, ProviderGateway } from "./types.ts";

export function unsupportedAgentsOperation() {
	return new KitError("conflict", "该 Agents API 会话不支持此操作");
}

type BashState = ToolApprovalsResponse & { turnId?: string };
type LocalSession = { session_id: string; agent_slug: string; subject_id: string };

function bashStopReason(state?: BashState) {
	if (!state?.requires_action || !state.batch_id) return;
	return { type: "requires_action", pending_batch_id: state.batch_id, pending_call_ids: state.pending_call_ids };
}

function waitingForAction(event: SessionEvent) {
	return event.type === "session_status" && stopReasonOf(event)?.type === "requires_action";
}

function activeToolStatus(event: SessionEvent, state?: BashState) {
	if (!waitingForAction(event)) return event;
	const reason = state?.turnId === event.event_id ? bashStopReason(state) : undefined;
	return {
		...event,
		metadata: { ...event.metadata, status: reason ? "idle" : "running", stop_reason: reason ?? null },
	};
}

/** 仅在这里选择会话 API，资源操作和 Mock 继续使用现有 gateway。 */
export function createSessionApiGateway({
	legacy,
	agents,
	index,
	requests,
	starts,
	fileTool,
	maLocalTools,
}: {
	legacy: ProviderGateway;
	agents: AgentsChatGateway | undefined;
	index: SessionIndex;
	requests: AgentsChatRequests;
	starts: AgentsSessionStartStore;
	maLocalTools?: { stream: ProviderGateway["streamEvents"] };
	fileTool?: {
		forMember(slug: string, memberId: string, selection?: LocalWorkspaceSelection): AgentsSessionTools | undefined;
		fulfill(sessionId: string, slug: string, memberId: string, signal: AbortSignal): Promise<void>;
		bashEnabled(slug: string, memberId: string): boolean;
		bashApprovals(sessionId: string, slug: string, memberId: string, signal?: AbortSignal): Promise<BashState>;
		cancelBash(sessionId: string): void;
	};
}): ProviderGateway {
	function requireAgents() {
		if (!agents) throw new KitError("provider_error", "Agents API 服务端配置不可用");
		return agents;
	}

	function bashState(local: LocalSession, signal?: AbortSignal) {
		if (fileTool?.bashEnabled(local.agent_slug, local.subject_id))
			return fileTool.bashApprovals(local.session_id, local.agent_slug, local.subject_id, signal);
	}

	async function recoveredBashStatus(local: LocalSession, signal: AbortSignal) {
		const state = await bashState(local, signal);
		if (state?.turnId && state.requires_action)
			return activeToolStatus(toAgentsTurnEvent({ id: state.turnId, status: "waiting" }), state);
	}

	function streamMa(
		sessionId: string,
		registered: string[] | undefined,
		options: Parameters<ProviderGateway["streamEvents"]>[1],
	) {
		return maLocalTools && registered?.length
			? maLocalTools.stream(sessionId, options)
			: legacy.streamEvents(sessionId, options);
	}
	async function decorateUser(sessionId: string, event: SessionEvent) {
		const turnId = event.metadata?.turn_id;
		if (event.role !== "user" || !event.event_id || typeof turnId !== "string") return event;
		const clientMessageId = await requests.clientMessageId(sessionId, turnId, event.event_id);
		return clientMessageId ? { ...event, metadata: { ...event.metadata, client_message_id: clientMessageId } } : event;
	}

	async function reconcile(sessionId: string, signal?: AbortSignal, observed?: SessionEvent) {
		const pending = await requests.pending(sessionId);
		if (!pending) return;
		const evidence = await requireAgents().readEvidence(
			sessionId,
			{
				turnId: pending.agents_after_turn_id,
				itemId: pending.agents_after_item_id,
			},
			signal,
			observed,
		);
		if (!evidence?.event.event_id || (pending.agents_turn_id && pending.agents_turn_id !== evidence.turn.id)) return;
		const observedEnd =
			observed?.type === "session_status" &&
			observed.event_id === evidence.turn.id &&
			stopReasonOf(observed)?.type !== "requires_action" &&
			["idle", "failed"].includes(sessionStatusOf(observed) ?? "");
		await requests.observe(
			sessionId,
			pending.request_key,
			evidence.turn.id,
			evidence.event.event_id,
			evidence.ended || observedEnd,
		);
		const echo = await decorateUser(sessionId, evidence.event);
		return echo.metadata?.client_message_id ? echo : undefined;
	}

	async function decorateStreamEvents(sessionId: string, event: SessionEvent, signal?: AbortSignal) {
		const echo = await reconcile(sessionId, signal, event);
		if (event.role !== "user") return echo ? [echo, event] : [event];
		if (echo && echo.event_id === event.event_id) return [echo];
		const projected = await decorateUser(sessionId, event);
		// 等待水位确认后再交付新用户 Item，避免同一条消息和乐观气泡同时显示。
		const events = echo ? [echo] : [];
		if (projected.metadata?.client_message_id || !(await requests.pending(sessionId))) events.push(projected);
		return events;
	}

	async function sessionToolStatus(detail: GatewaySessionInfo, local: LocalSession): Promise<GatewaySessionInfo> {
		if (detail.stop_reason?.type !== "requires_action" || !fileTool?.forMember(local.agent_slug, local.subject_id))
			return detail;
		const reason = bashStopReason(await bashState(local));
		return { ...detail, status: reason ? "idle" : "running", stop_reason: reason };
	}

	function streamApprovalOptions(local: LocalSession) {
		const { session_id, agent_slug, subject_id } = local;
		return {
			syncActions: fileTool
				? (signal: AbortSignal) => fileTool.fulfill(session_id, agent_slug, subject_id, signal)
				: undefined,
			readySnapshot: fileTool?.bashEnabled(agent_slug, subject_id)
				? (signal: AbortSignal) => recoveredBashStatus(local, signal)
				: undefined,
		};
	}

	async function getSession(sessionId: string) {
		const local = await index.get(sessionId);
		if (local?.session_api !== "agents") return legacy.getSession(sessionId);
		const runtime = requireAgents();
		const detail = await runtime.getSession(sessionId);
		if (!detail) return null;
		await reconcile(sessionId);
		const info = await sessionToolStatus(detail, local);
		if (await requests.pending(sessionId)) {
			return info.stop_reason ? info : { ...info, status: "running" };
		}
		if (info.usage || info.status !== "idle" || info.stop_reason) return info;
		const head = await runtime.readHead(sessionId);
		if (!head.turn && !head.itemId && !(await requests.hasRequests(sessionId))) {
			return { ...info, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } };
		}
		return info;
	}

	return {
		...legacy,
		createSession(input) {
			if (input.sessionApi !== "agents") return legacy.createSession(input);
			const start = input.agentsStart;
			const tools = start && fileTool?.forMember(start.agentSlug, start.memberId, start.localWorkspace);
			return requireAgents().createSession(input, tools);
		},
		findAgentsStart(agentId, startId) {
			return requireAgents().findStart(agentId, startId);
		},
		getSession,
		async prepareAgentsSend(sessionId) {
			await reconcile(sessionId);
			const runtime = requireAgents();
			const info = await runtime.getSession(sessionId);
			if (!info) throw new KitError("not_found", "会话不存在");
			const head = await runtime.readHead(sessionId);
			if (
				info.status === "running" ||
				info.stop_reason ||
				(head.turn && !agentsTurnEnded(head.turn)) ||
				(await requests.pending(sessionId))
			) {
				throw new KitError("conflict", "上一轮 Agents 会话仍待确认，请稍后重试", { retryable: true });
			}
			return { turnId: head.turn?.id ?? null, itemId: head.itemId ?? null };
		},
		async sendMessage(sessionId, input) {
			if (!(await index.usesAgentsApi(sessionId))) return legacy.sendMessage(sessionId, input);
			const runtime = requireAgents();
			// 占位前后之间可能有另一个进程完成了一轮。发 POST 前重核同一水位，避免关联到上一轮。
			try {
				const pending = await requests.pending(sessionId);
				const head = await runtime.readHead(sessionId);
				if (
					!pending ||
					pending.request_key !== `message:${input.clientMessageId}` ||
					pending.agents_after_turn_id !== (head.turn?.id ?? null) ||
					pending.agents_after_item_id !== head.itemId
				)
					throw new GatewaySendRejectedError(409);
			} catch {
				throw new GatewaySendRejectedError(409);
			}
			return runtime.sendMessage(sessionId, input);
		},
		async interrupt(sessionId) {
			if (!(await index.usesAgentsApi(sessionId))) return legacy.interrupt(sessionId);
			fileTool?.cancelBash(sessionId);
			return requireAgents().interrupt(sessionId);
		},
		async deleteSession(sessionId) {
			return ((await index.usesAgentsApi(sessionId)) ? requireAgents() : legacy).deleteSession(sessionId);
		},
		async archiveSession(sessionId) {
			if (await index.usesAgentsApi(sessionId)) throw unsupportedAgentsOperation();
			return legacy.archiveSession(sessionId);
		},
		async mountSessionResource(sessionId, input) {
			if (await index.usesAgentsApi(sessionId)) throw unsupportedAgentsOperation();
			return legacy.mountSessionResource(sessionId, input);
		},
		async unmountSessionResource(sessionId, resourceId) {
			if (await index.usesAgentsApi(sessionId)) throw unsupportedAgentsOperation();
			return legacy.unmountSessionResource(sessionId, resourceId);
		},
		async respondToolApproval(sessionId, input) {
			if (await index.usesAgentsApi(sessionId)) throw unsupportedAgentsOperation();
			return legacy.respondToolApproval(sessionId, input);
		},
		async listThreads(sessionId, options) {
			if (await index.usesAgentsApi(sessionId)) return { data: [], next_page_token: null };
			return legacy.listThreads(sessionId, options);
		},
		async listThreadEvents(sessionId, threadId, options) {
			if (await index.usesAgentsApi(sessionId)) throw new KitError("not_found", "线程不存在");
			return legacy.listThreadEvents(sessionId, threadId, options);
		},
		async listSessionFiles(sessionId) {
			if (await index.usesAgentsApi(sessionId)) return [];
			return legacy.listSessionFiles(sessionId);
		},
		async listEvents(sessionId, options) {
			const local = await index.get(sessionId);
			if (local?.session_api !== "agents") return legacy.listEvents(sessionId, options);
			const runtime = requireAgents();
			if (!options?.pageToken && !options?.afterId && (await starts.ownsFirstTurn(sessionId))) {
				await runtime.waitForInitialHistory(sessionId, options?.signal);
			}
			const result = await runtime.listEvents(sessionId, options);
			await reconcile(sessionId, options?.signal);
			const hasTools = fileTool?.forMember(local.agent_slug, local.subject_id);
			const state =
				hasTools && result.events.some(waitingForAction) ? await bashState(local, options?.signal) : undefined;
			const snapshots = hasTools ? result.events.map((event) => activeToolStatus(event, state)) : result.events;
			const events = await Promise.all(snapshots.map((event) => decorateUser(sessionId, event)));
			const pending = await requests.pending(sessionId);
			return {
				...result,
				events: pending ? events.filter((event) => event.role !== "user" || event.metadata?.client_message_id) : events,
			};
		},
		async *streamEvents(sessionId, options) {
			const local = await index.get(sessionId);
			if (local?.session_api !== "agents") {
				yield* streamMa(sessionId, local?.ma_local_tools, options);
				return;
			}
			const enabled = fileTool?.forMember(local.agent_slug, local.subject_id);
			for await (const snapshot of requireAgents().streamEvents(sessionId, {
				...options,
				...streamApprovalOptions(local),
			})) {
				// requires_action 通知已查过当前批次；独立的 Turn waiting 事件也可触发恢复。
				const needsCheck = enabled && waitingForAction(snapshot) && !stopReasonOf(snapshot)?.pending_batch_id;
				const event = needsCheck ? activeToolStatus(snapshot, await bashState(local, options?.signal)) : snapshot;
				if (event.role === "user" || event.type === "session_status") {
					yield* await decorateStreamEvents(sessionId, event, options?.signal);
				} else {
					yield event;
				}
			}
		},
	};
}
