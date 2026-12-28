import { AbortScope } from "../internal/abort-scope.ts";
import {
	type AttachmentRef,
	composeSkillDirective,
	composeWriteTarget,
	KitError,
	type SessionEvent,
	type ToolApproval,
	type ToolApprovalDecision,
	ToolApprovalDecisionSchema,
	type ToolApprovalsResponse,
	type WriteTarget,
} from "../protocol/index.ts";
import type { ChatProvider } from "../providers/contract.ts";
import { accessError } from "./access-error.ts";
import { streamWithSessionHistory } from "./history-stream.ts";
import { type ChatMultiAgent, createMultiAgentRuntime } from "./multi-agent.ts";
import { type BackoffOptions, createBackoff, sleep } from "./reconnect.ts";
import { watchRemoteStatus } from "./remote-status.ts";
import { createControllerStore, type SessionSnapshot, type SessionStore } from "./session-store.ts";

export interface ChatSnapshot extends SessionSnapshot {
	multiAgent: ChatMultiAgent;
}

/** 仅回传提交前的查询凭据，不从 SSE、组件输入或先前的审批列表获取。 */
type ReviewRequest = ToolApproval & { review_token?: unknown };

function withoutReviewToken({ review_token: _, ...request }: ReviewRequest): ToolApproval {
	return request;
}

function approvalFingerprint(approval: Omit<ToolApproval, "status"> | undefined): string | undefined {
	if (!approval) return;
	return JSON.stringify([
		approval.request_event_id,
		approval.name,
		approval.tool_type,
		approval.server_label,
		approval.session_thread_id,
		approval.arguments,
		approval.write_target,
		approval.write_blocked,
	]);
}

function reviewedDecision(decision: ToolApprovalDecision, response: ToolApprovalsResponse, reviewed?: string) {
	const request: ReviewRequest | undefined = response.requests.find(
		(item) => item.batch_id === decision.batch_id && item.call_id === decision.call_id,
	);
	const token = request?.review_token;
	if (token === undefined) return decision;
	if (
		!reviewed ||
		!request?.actionable ||
		(request.status !== undefined && request.status !== "pending") ||
		approvalFingerprint(request) !== reviewed ||
		!response.requires_action ||
		response.batch_id !== decision.batch_id ||
		!response.pending_call_ids.includes(decision.call_id) ||
		typeof token !== "string" ||
		!token.trim()
	)
		throw new KitError("conflict", "审批状态已经变化，请刷新后重新查看并确认");
	return { ...decision, review_token: token };
}

export interface ChatSendOptions {
	writeTarget?: WriteTarget;
	clientMessageId?: string;
	attachments?: AttachmentRef[];
	skills?: string[];
	/** 只允许已就绪的会话写入，断线期间由用户在同步后重新确认。 */
	requireConnected?: boolean;
	/** 仅回传本次发送受理的 Provider 事件 ID，不从 SSE、历史或乐观消息推断。 */
	onAcknowledged?: (eventIds: readonly string[]) => void;
}

/** 乐观气泡与服务端发送层共用同一 compose（ADR-0016）：气泡投影按协议 token 显示，回显前后视觉一致。 */
function optimisticSkillText(text: string, options: ChatSendOptions): string {
	const value = options.skills?.length ? composeSkillDirective(text, options.skills) : text;
	return options.writeTarget ? composeWriteTarget(value, options.writeTarget) : value;
}

/** 正文保持输入原文（含 /name 标记），skills 授权名单并列上送，服务端负责 token 转换。 */
function sendRequestBody(text: string, clientMessageId: string, options: ChatSendOptions) {
	return {
		text,
		client_message_id: clientMessageId,
		...(options.writeTarget ? { write_target: options.writeTarget } : {}),
		...(options.skills?.length ? { skills: options.skills } : {}),
		...(options.attachments?.length ? { attachments: options.attachments } : {}),
	};
}

export interface ChatController {
	store: SessionStore;
	getSnapshot(): ChatSnapshot;
	subscribe(listener: () => void): () => void;
	/** 返回回放结束的 ready；订阅持续到 dispose 或不可恢复错误。 */
	connect(): Promise<void>;
	/** 保留消息和乐观状态，重新同步历史，不重发写操作。 */
	resync(): Promise<void>;
	send(text: string, options?: ChatSendOptions): Promise<void>;
	stop(): Promise<void>;
	refreshApprovals(): Promise<void>;
	submitApproval(decision: ToolApprovalDecision, options?: { requireConnected?: boolean }): Promise<void>;
	dispose(): void;
	readonly connected: boolean;
}

/** 无 React 的连接与请求编排；网络结果不明的写操作绝不自动重发。 */
export function createChatController(
	client: ChatProvider,
	sessionId: string,
	options: { backoff?: BackoffOptions; historyOnly?: boolean } = {},
): ChatController {
	const store = createControllerStore(sessionId, { transformMessage: client.transformMessage?.bind(client) });
	const listeners = new Set<() => void>();
	let snapshot: ChatSnapshot;
	let publishThreads: () => void = () => undefined;
	const multiAgent = createMultiAgentRuntime(client, sessionId, () => publishThreads());
	function publish() {
		const agentView = multiAgent.getSnapshot();
		snapshot = {
			...store.getSnapshot(),
			...(options.historyOnly ? { canSend: false } : {}),
			multiAgent: agentView,
			threads: Object.fromEntries(agentView.threads.map((thread) => [thread.id, thread.messages])),
		};
		for (const listener of listeners) listener();
	}
	publishThreads = publish;
	const unsubscribeStore = store.subscribe(publish);
	publish();
	const abort = new AbortController();
	let disposed = false;
	let loop: Promise<void> | null = null;
	let connected = false;
	let refresh: ((cursor?: string | null) => void) | undefined;
	let conflict: KitError | undefined;
	let forceFull = false;
	let refused: KitError | undefined;
	let attemptScope: AbortScope | undefined;
	const monitor = watchRemoteStatus(
		client,
		sessionId,
		store.getSnapshot,
		() => {
			if (connected && refresh) void resync().catch(() => undefined);
			else if (!refresh) forceFull = true;
		},
		(error) => {
			refused = error;
			attemptScope?.fail(error);
		},
	);
	// 原始 SSE 适配器可能没有传输 cursor，使用本地修订号识别查询期间的事件变化。
	let streamRevision = 0;
	const waiters = new Set<{ resolve: () => void; reject: (reason: unknown) => void }>();
	const submissions = new Set<string>();
	const cancelled = () => new KitError("conflict", "会话连接已关闭");
	const assertCurrent = () => {
		if (disposed) throw cancelled();
		if (refused) throw refused;
	};
	const assertLive = () => {
		assertCurrent();
		if (options.historyOnly) throw new KitError("forbidden", "该会话仅可查看历史");
	};
	function settle(error?: unknown) {
		for (const waiter of waiters) error ? waiter.reject(error) : waiter.resolve();
		waiters.clear();
	}

	function streamOptions(backoff: ReturnType<typeof createBackoff>, signal: AbortSignal) {
		return {
			after: forceFull ? null : store.getSnapshot().lastCursor,
			signal,
			onReset: () => {
				if (disposed) return;
				streamRevision++;
				multiAgent.reset();
				store.beginReplay();
			},
			onEvent: (event: SessionEvent, cursor?: string) => {
				if (disposed) return;
				if (store.applyEvent(event, cursor, multiAgent.observe) === "applied") streamRevision++;
				if (connected) monitor.progress();
			},
			onReady: (info: { cursor?: string | null }) => {
				if (disposed) return;
				streamRevision++;
				store.finishReplay(info.cursor);
				multiAgent.ready();
				store.clearStreamError();
				conflict = undefined;
				forceFull = false;
				connected = true;
				store.setConnection("connected");
				if (!options.historyOnly) monitor.progress();
				backoff.reset();
				settle();
			},
			onDone: () => {
				if (!disposed) store.onStreamDone();
			},
		};
	}
	async function recover(error: unknown, backoff: ReturnType<typeof createBackoff>): Promise<boolean> {
		connected = false;
		if (disposed) return false;
		refused ??= accessError(error);
		if (refused) {
			monitor.cancel();
			multiAgent.reset();
			store.reset(sessionId);
			store.onStreamError({ code: refused.code, message: refused.message });
			settle(refused);
			return false;
		}
		const failure =
			error instanceof KitError
				? error
				: new KitError("provider_error", error instanceof Error ? error.message : "事件连接失败", { retryable: true });
		store.onStreamError({ code: failure.code, message: failure.message });
		store.setConnection("reconnecting");
		const delay = failure.retryable ? backoff.next() : null;
		if (delay === null) {
			store.setConnection("disconnected");
			settle(failure);
			return false;
		}
		if (!options.historyOnly) monitor.anomaly();
		return waitForReconnect(delay);
	}
	async function waitForReconnect(delay: number) {
		const pause = new AbortScope(abort.signal);
		attemptScope = pause;
		try {
			await sleep(delay, pause.signal).catch(() => undefined);
			return !disposed;
		} finally {
			attemptScope = undefined;
			pause.dispose();
		}
	}

	function showHistory(events: SessionEvent[]) {
		// 无游标重试时继续显示上一份快照，等新一轮对账成功后再整体替换。
		if (disposed || refused || store.getSnapshot().historyLoaded) return;
		streamRevision++;
		store.beginReplay();
		for (const event of events) store.applyEvent(event);
		store.finishReplay(null);
	}

	function onConflict(exhausted: boolean) {
		if (disposed) return;
		if (!exhausted) return monitor.anomaly();
		monitor.cancel();
		conflict = new KitError("provider_error", "会话快照仍不一致，请重试同步");
		store.onStreamError({ code: conflict.code, message: conflict.message });
		store.setConnection("disconnected");
		settle(conflict);
	}

	async function subscribeOnce(backoff: ReturnType<typeof createBackoff>) {
		if (refused) throw refused;
		const scope = new AbortScope(abort.signal);
		attemptScope = scope;
		try {
			await streamWithSessionHistory(
				client,
				sessionId,
				streamOptions(backoff, scope.signal),
				showHistory,
				options.historyOnly,
				{
					register: (start) => {
						refresh = start;
					},
					inProgress: store.getInProgressEvents,
					conflict: onConflict,
				},
			);
		} finally {
			refresh = undefined;
			conflict = undefined;
			attemptScope = undefined;
			scope.dispose();
		}
	}
	async function runLoop() {
		const backoff = createBackoff(options.backoff);
		let attempt = 0;
		while (!disposed) {
			store.setConnection(attempt++ ? "reconnecting" : "connecting");
			try {
				await subscribeOnce(backoff);
				if (options.historyOnly) return;
				connected = false;
				store.setConnection("disconnected");
				settle(new KitError("conflict", "会话订阅已经结束"));
				return;
			} catch (error) {
				if (!(await recover(error, backoff))) return;
			}
		}
	}

	function connect(): Promise<void> {
		if (disposed) return Promise.reject(cancelled());
		if (refused || conflict) return Promise.reject(refused ?? conflict);
		if (connected) return Promise.resolve();
		const ready = new Promise<void>((resolve, reject) => waiters.add({ resolve, reject }));
		if (!loop)
			loop = runLoop().finally(() => {
				loop = null;
				monitor.cancel();
			});
		return ready;
	}
	function connectForWrite(requireConnected?: boolean) {
		if (requireConnected && !connected) throw new KitError("conflict", "会话尚未同步完成，请在连接恢复后重试");
		return connect();
	}
	async function resync() {
		assertCurrent();
		if (refresh && (connected || conflict)) {
			connected = false;
			conflict = undefined;
			forceFull = true;
			store.clearStreamError();
			store.setConnection("reconnecting");
			refresh(store.getSnapshot().lastCursor);
		} else if (!refresh && store.getSnapshot().connection === "disconnected") {
			if (loop) await loop;
			forceFull = true;
		}
		await connect();
	}
	async function refreshApprovalsChecked(): Promise<ToolApprovalsResponse | undefined> {
		assertLive();
		const revision = streamRevision;
		const response = await client.toolApprovals(sessionId);
		assertCurrent();
		if (revision !== streamRevision) return;
		for (const approval of response.requests)
			store.setApprovalStatus(approval.batch_id, approval.call_id, approval.status ?? "pending");
		store.setApprovals({ ...response, requests: response.requests.map(withoutReviewToken) });
		return response;
	}
	async function refreshApprovals(): Promise<void> {
		await refreshApprovalsChecked();
	}
	function approvalFor(decision: ToolApprovalDecision) {
		return store
			.getSnapshot()
			.approvals.find((item) => item.batch_id === decision.batch_id && item.call_id === decision.call_id);
	}
	function validateDecision(decision: ToolApprovalDecision, reviewed: string | undefined) {
		const approval = approvalFor(decision);
		if (!approval?.actionable || approval.status !== "pending") throw new KitError("conflict", "审批已过期或已经处理");
		if (decision.result === "allow" && approval.write_blocked)
			throw new KitError("forbidden", "云端请求与本轮写入限制冲突");
		if (reviewed !== undefined && approvalFingerprint(approval) !== reviewed)
			throw new KitError("conflict", "工具参数已经变化，请重新查看并确认");
	}
	async function reconcileDecision(decision: ToolApprovalDecision, error: unknown) {
		if (disposed) return;
		store.setApprovalStatus(
			decision.batch_id,
			decision.call_id,
			error instanceof KitError && error.status === 409 ? "stale" : "uncertain",
		);
		await refreshApprovals().catch(() => undefined);
	}

	return {
		store,
		getSnapshot: () => snapshot,
		subscribe: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		connect,
		resync,
		get connected() {
			return connected;
		},
		async send(text, sendOptions = {}) {
			assertLive();
			await connectForWrite(sendOptions.requireConnected);
			assertCurrent();
			if (!store.getSnapshot().canSend) throw new KitError("conflict", "当前会话尚未就绪或正在等待工具审批");
			const clientMessageId = sendOptions.clientMessageId ?? `cm_${Math.random().toString(36).slice(2)}`;
			const pending = store.beginTurn({
				text: optimisticSkillText(text, sendOptions),
				clientMessageId,
				...(sendOptions.attachments?.length ? { attachments: sendOptions.attachments } : {}),
			});
			monitor.progress(true);
			let eventIds: readonly string[] = [];
			try {
				const result = await client.sendMessage(sessionId, sendRequestBody(text, clientMessageId, sendOptions));
				assertCurrent();
				store.acknowledgePending(pending.messageId, result.event_ids, pending.generation);
				if (result.accepted && result.session_id === sessionId) eventIds = result.event_ids;
			} catch (error) {
				if (!disposed) store.setPendingStatus(pending.messageId, "failed", pending.generation);
				throw error;
			}
			sendOptions.onAcknowledged?.(eventIds);
		},
		async stop() {
			assertLive();
			if (!connected || !store.getSnapshot().turnRunning)
				throw new KitError("conflict", "当前会话尚未就绪或没有运行中的回合");
			store.markStopping();
			try {
				await client.interrupt(sessionId);
				assertCurrent();
			} catch (error) {
				if (!disposed) store.clearStopping();
				throw error;
			}
		},
		refreshApprovals,
		async submitApproval(input, submitOptions) {
			assertLive();
			const decision = ToolApprovalDecisionSchema.parse(input);
			const key = JSON.stringify([decision.batch_id, decision.call_id]);
			if (submissions.has(key)) throw new KitError("conflict", "该审批正在提交");
			submissions.add(key);
			let posted = false;
			const reviewed = approvalFingerprint(approvalFor(decision));
			try {
				await connectForWrite(submitOptions?.requireConnected);
				const revision = streamRevision;
				const refreshed = await refreshApprovalsChecked();
				assertCurrent();
				if (!connected || !refreshed || revision !== streamRevision)
					throw new KitError("conflict", "审批状态已经变化，请刷新后重新查看并确认");
				validateDecision(decision, reviewed);
				const body = reviewedDecision(decision, refreshed, reviewed);
				store.setApprovalStatus(decision.batch_id, decision.call_id, "submitting");
				posted = true;
				await client.submitToolApproval(sessionId, body);
				assertCurrent();
				store.setApprovalStatus(decision.batch_id, decision.call_id, "submitted");
			} catch (error) {
				if (posted) await reconcileDecision(decision, error);
				throw error;
			} finally {
				submissions.delete(key);
			}
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			connected = false;
			monitor.cancel();
			abort.abort();
			multiAgent.dispose();
			unsubscribeStore();
			settle(cancelled());
			store.setConnection("disconnected");
		},
	};
}
