import { Inject, Injectable } from "@nestjs/common";
import {
	type AttachmentRef,
	type CatalogMemoryStore,
	type ClarificationResponse,
	composeSkillDirective,
	composeWriteTarget,
	deriveApprovalState,
	inferWriteTarget,
	KitError,
	type LocalToolOutput,
	type SessionSummary,
	type SseFrame,
	stableEventId,
	type ToolApprovalDecision,
	type WriteTarget,
} from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "../../../config.ts";
import type { GatewaySendInput, GatewaySessionInfo, ProviderGateway } from "../../../gateway/types.ts";
import { StoreDatabase } from "../../../store/database.ts";
import { DEFAULT_MOUNT_PREFIX, resolveMounts } from "../../../utils/attachments.ts";
import type { EventBufferRegistry } from "../../../utils/event-buffer.ts";
import { createEventBufferRegistry } from "../../../utils/event-buffer.ts";
import { KIT_CONFIG, KIT_EVENT_BUFFERS, KIT_METRICS, KIT_PROVIDER_GATEWAY } from "../../../utils/injection-tokens.ts";
import type { Metrics } from "../../../utils/metrics.ts";
import { MemberUsageService } from "../member-usage.ts";
import { type RecordSendTurn, UsageLimitService } from "../usage/usage-limits.ts";
import { LocalToolService } from "./local-tools.ts";
import { SessionDeletionService } from "./session-deletion.ts";
import { SessionHistoryService } from "./session-history.ts";
import type { SessionDirectoryQuery } from "./session-index.ts";
import { type DebugSessionTarget, SessionIndexService } from "./session-index.ts";
import { SessionMessageSyncService } from "./session-message-sync.ts";
import { SessionMutations } from "./session-mutations.ts";
import { type AcceptedTurn, SessionRuntimeService } from "./session-runtime.ts";
import { SessionStreams, type SettledTurn } from "./session-streams.ts";
import { ToolApprovalService } from "./tool-approvals.ts";
import { WriteApprovalProof } from "./write-approval-proof.ts";

function sessionResources(memoryStores: CatalogMemoryStore[] = [], vaultIds: string[] = [], environmentId?: string) {
	return {
		...(environmentId ? { environmentId } : {}),
		...(memoryStores.length ? { memoryStores } : {}),
		...(vaultIds.length ? { vaultIds } : {}),
	};
}

type SessionTimingConfig = Pick<ServerConfig, "pingIntervalMs" | "fileScanTimeoutMs"> & {
	sessionDeletionTiming?: { timeoutMs?: number; pollMs?: number };
};

function debugRuntime(target: DebugSessionTarget) {
	if (target.source !== "template") return { remoteAgentId: target.remote_agent_id };
	return {
		remoteAgentId: target.remote_agent_id,
		remoteAgentVersion: target.agent_version,
		remoteEnvironmentId: target.remote_environment_id,
		memoryStores: target.memory_stores,
		vaultIds: target.vault_ids,
	};
}

/**
 * 会话服务：建会话、发消息、历史分页、SSE 帧流、artifact 下载代理。
 * SSE 语义见 docs/protocol.md：ready → 回放 → 实时 → done；ping 保活；
 * 静默断流由客户端 ping 超时判定，服务端不发假 done。
 */
@Injectable()
export class SessionService {
	private readonly mutations;
	private readonly streams;
	private readonly deleteSession;
	private readonly approvals;
	private readonly writeProof;
	private readonly local;
	// 独立设备会话只允许一个原始待办。中断先作废在途校验，再请求上游停止。
	private readonly deviceOutputs = new Map<string, AbortController>();
	private readonly stopping = new Map<string, number>();
	private activeStreams;
	private readonly pendingOps: Set<Promise<void>>;
	private readonly fileScanTimeoutMs;
	private readonly reconcileInflight;
	private readonly reconcileCheckedAt;
	private readonly RECONCILE_TIMEOUT_MS;
	private readonly STALE_RUNNING_MS;
	private readonly RECONCILE_RECHECK_MS;

	constructor(
		@Inject(KIT_PROVIDER_GATEWAY) private readonly gateway: ProviderGateway,
		@Inject(SessionHistoryService) private readonly history: SessionHistoryService,
		@Inject(KIT_EVENT_BUFFERS) private readonly buffers: EventBufferRegistry,
		@Inject(SessionIndexService) private readonly sessionIndex: SessionIndexService,
		@Inject(KIT_CONFIG) config: SessionTimingConfig,
		@Inject(KIT_METRICS) private readonly metrics: Metrics,
		@Inject(MemberUsageService) private readonly memberUsage: MemberUsageService,
		@Inject(UsageLimitService) private readonly usageLimits: UsageLimitService,
		@Inject(StoreDatabase) db: StoreDatabase,
		@Inject(SessionRuntimeService) private readonly runtime: SessionRuntimeService,
		@Inject(SessionMessageSyncService) private readonly messageSync: SessionMessageSyncService,
	) {
		this.fileScanTimeoutMs = config.fileScanTimeoutMs;
		this.activeStreams = 0;
		const pendingOps = new Set<Promise<void>>();
		const latestBySession = new Map<string, Promise<void>>();
		this.pendingOps = pendingOps;
		const enqueueStream = messageSync.enqueueStream();
		const enqueue = async (sessionId: string, triggerType: string, identity?: SettledTurn) => {
			if (!enqueueStream) return;
			try {
				const suffix =
					identity === undefined
						? (await sessionIndex.replica(sessionId))?.lastEventAt || "_open"
						: typeof identity === "string"
							? `queued_${identity}`
							: `resumed_${identity.resumedTerminal}`;
				await enqueueStream({
					webhookId: `sse_${sessionId}_${suffix}`,
					sessionId,
					triggerType,
				});
			} catch (error) {
				console.error("[kit-server] 会话消息入队失败", error);
			}
		};
		const trackPending = (sessionId: string, work: Promise<void>) => {
			const tracked = work.finally(() => {
				pendingOps.delete(tracked);
				if (latestBySession.get(sessionId) === tracked) latestBySession.delete(sessionId);
			});
			pendingOps.add(tracked);
			latestBySession.set(sessionId, tracked);
			return tracked;
		};
		this.streams = new SessionStreams(gateway, history, buffers, runtime, config.pingIntervalMs, {
			endedInputs: sessionIndex,
			// 状态回落（含订阅水合的历史终态）只同步 status：last_event_at 是侧栏「最近」排序依据，
			// 点开回看不得推进它；归档是显式操作，事件回放/水合也不得把已归档行改回 idle。
			onStatus: (sessionId, status, settled) => {
				const update = trackPending(
					sessionId,
					(async () => {
						await sessionIndex.setStatusUnlessArchived(sessionId, status);
						if (settled) await sessionIndex.sealEpoch(sessionId);
					})(),
				);
				void update.catch((error: unknown) => {
					console.error("[kit-server] 同步会话索引状态失败", error);
				});
			},
			onLiveSettled: (sessionId, status, identity) => {
				const write = latestBySession.get(sessionId) ?? Promise.resolve();
				const pending = trackPending(
					sessionId,
					write.then(
						() => enqueue(sessionId, `sse.${status}`, identity),
						() => undefined,
					),
				);
				void pending.catch((error: unknown) => {
					console.error("[kit-server] 会话消息入队失败", error);
				});
			},
			onSessionRemoved: (sessionId) => {
				const pending = trackPending(sessionId, enqueue(sessionId, "sse.removed"));
				void pending.catch((error: unknown) => {
					console.error("[kit-server] 会话消息入队失败", error);
				});
			},
		});
		this.writeProof = new WriteApprovalProof(db);
		this.approvals = new ToolApprovalService(
			gateway,
			history,
			buffers,
			usageLimits.runApproval.bind(usageLimits),
			this.writeProof,
		);
		this.local = new LocalToolService(gateway, history, buffers, usageLimits, this.streams, this.writeProof, metrics);
		this.deleteSession = new SessionDeletionService({
			gateway,
			history,
			buffers,
			sessionIndex,
			memberUsage,
			usageLimits,
			db,
			messages: messageSync.messages,
			flushMessages: (sessionId, deadline) => messageSync.flush(sessionId, deadline),
			...config.sessionDeletionTiming,
		});
		this.mutations = new SessionMutations((id) => this.deleteSession.blocksMutations(id));
		/**
		 * running 回合即使订阅者离开也由共享泵继续跟踪到终态并回写索引。尚无实时主状态或校验证据时，
		 * 列表通过 Provider 详情和历史对账。详情不可查询、状态未知或超时时保留原值，
		 * 同一会话 60 秒内不重复探测。
		 */
		this.STALE_RUNNING_MS = 2 * 60_000;
		this.RECONCILE_RECHECK_MS = 60_000;
		this.RECONCILE_TIMEOUT_MS = 3_000;
		this.reconcileCheckedAt = new Map<string, number>();
		this.reconcileInflight = new Map<string, Promise<boolean>>();
	}

	async create(
		input: {
			subjectId: string;
			title?: string;
			files?: AttachmentRef[];
		} & (
			| {
					purpose?: "experience";
					agentSlug: string;
					catalogEntryId?: string;
					remoteAgentId: string;
					remoteAgentVersion?: number;
					remoteEnvironmentId?: string;
					memoryStores?: CatalogMemoryStore[];
					vaultIds?: string[];
			  }
			| { purpose: "admin_debug"; debug: DebugSessionTarget }
		),
		authorize?: () => Promise<void>,
	) {
		// 挂载路径在此解析并落库：provider 事后查不到绑定关系，本地索引是唯一可回显的来源
		const mounts = input.files?.length ? resolveMounts(input.files) : [];
		if (mounts.length) await this.waitForFilesReady(mounts);
		const target = input.purpose === "admin_debug" ? debugRuntime(input.debug) : input;
		await authorize?.();
		const info = await this.gateway.createSession({
			agentId: target.remoteAgentId,
			...(target.remoteAgentVersion !== undefined ? { agentVersion: target.remoteAgentVersion } : {}),
			...(input.title ? { title: input.title } : {}),
			...sessionResources(target.memoryStores, target.vaultIds, target.remoteEnvironmentId),
		});
		// 文件不进创建载荷（实测 2026-11-03：创建时 file_resource 回显成功但沙箱不物化），
		// 改在建会话后走运行时挂载（实测可见），失败即建会话失败。
		const files = await this.mountAfterCreate(info.session_id, mounts, authorize);
		await this.sessionIndex.create({
			...input,
			sessionId: info.session_id,
			...(files.length ? { files } : {}),
		});
		this.metrics.count("kit_sessions_created_total", { gateway: this.gateway.mode });
		return { ...info, ...(files.length ? { files } : {}) };
	}

	private async prepareMessage(
		sessionId: string,
		rest: GatewaySendInput,
		skills?: string[],
		writeTarget?: WriteTarget,
	) {
		// 仅复核客户端明确启用的自动判断。手选和未启用本机的旧客户端沿用原语义。
		if (writeTarget?.source === "inferred") {
			const expected = inferWriteTarget(rest.text);
			if (expected?.location !== writeTarget.location || expected.path !== writeTarget.path)
				throw new KitError("invalid_request", "自动判断的写入位置与原消息不符，请重新核对");
			if (writeTarget.location === "confirm")
				throw new KitError("invalid_request", "请先明确选择本机或云端写入位置，再发送消息");
		}
		// 技能指令头在 mock/live 共用的发送路径合成（ADR-0016）：只转换 skills 授权名单内的标记。
		const sendInput = skills?.length ? { ...rest, text: composeSkillDirective(rest.text, skills) } : rest;
		if (writeTarget) {
			const policy = await this.gateway.getLocalTools(sessionId);
			if (
				policy.mode !== "preset" ||
				!policy.writeProtection ||
				(writeTarget.location === "cloud" && policy.writeProtection !== "approval")
			)
				throw new KitError("invalid_request", "当前会话无法保证写入位置，请使用已核实云写审批或只读的智能体新建会话");
			sendInput.text = composeWriteTarget(sendInput.text, writeTarget);
			if (sendInput.text.length > 32000) throw new KitError("invalid_request", "添加本轮写入限制后消息过长");
		}
		return sendInput;
	}

	/** 删除和历史删除状态保护同时覆盖队列更新、引导偏好。 */
	writeInbox<T>(sessionId: string, write: () => Promise<T>, origin?: ReturnType<SessionStreams["watchTurn"]>) {
		return this.mutations.run(sessionId, origin ? () => this.streams.use(sessionId, write, origin) : write);
	}

	removeQueued(sessionId: string, eventId: string) {
		this.streams.removeQueued(sessionId, eventId);
	}

	readInbox(sessionId: string) {
		const query = this.gateway.inbox?.bind(this.gateway);
		if (!query) throw new KitError("provider_error", "当前服务暂不支持等待队列");
		return this.streams.readInbox(sessionId, () => query(sessionId));
	}

	watchTurn(sessionId: string, expectedTurnId?: string, boundary?: string | null, inputId?: string) {
		if (inputId !== undefined && (!inputId || boundary === undefined))
			throw new KitError("invalid_request", "请同时指定引导目标轮次和前一主轮终态");
		if (boundary !== undefined && !expectedTurnId) throw new KitError("invalid_request", "请同时指定引导目标轮次");
		return this.streams.watchTurn(sessionId, expectedTurnId, boundary, inputId);
	}

	/** 等准入通过后再记录发送前游标。排队、同轮补充和幂等回放均不覆盖活动轮。 */
	private turnBeforeSend(id: string, clientMessageId?: string): Omit<AcceptedTurn, "eventIds"> {
		const buffer = this.buffers.ensure(id);
		return {
			previousStatus: this.runtime.statusMarker(buffer.latestStatus, buffer),
			knownUserIds: new Set(
				buffer.events.filter((event) => event.role === "user").map((event) => event.event_id || stableEventId(event)),
			),
			after: buffer.events.length,
			sequence: buffer.sequence + 1,
			clientMessageId,
		};
	}

	/** 准入在订阅就绪与审批校验之后等待完成，发送前不得放过异步用量检查。 */
	async send(
		sessionId: string,
		input: GatewaySendInput & { attachments?: AttachmentRef[]; skills?: string[]; writeTarget?: WriteTarget },
		recordTurn?: RecordSendTurn,
		authorize?: () => Promise<void>,
		onProviderSend?: () => void,
		origin = input.delivery === "steer" ? this.watchTurn(sessionId) : undefined,
	) {
		return this.mutations.run(sessionId, () =>
			this.streams.use(
				sessionId,
				async () => {
					await authorize?.();
					if (
						deriveApprovalState(this.buffers.get(sessionId)?.events ?? [], this.buffers.get(sessionId)?.latestStatus)
							.requires_action
					)
						throw new KitError("conflict", "请先处理工具审批");
					const { attachments, skills, writeTarget, ...rest } = input;
					const sendInput = await this.prepareMessage(sessionId, rest, skills, writeTarget);
					// 客户端对首条消息会同时传建会话 files 与消息 attachments：已绑定的只落关联，不重复挂载。
					const requested = attachments ?? [];
					const session = await this.sessionIndex.get(sessionId);
					const stored = session?.files ?? [];
					const bound = stored.filter((f) => requested.some((r) => r.file_id === f.file_id));
					const boundIds = new Set(bound.map((f) => f.file_id));
					const mounts = await this.prepareMounts(
						sessionId,
						requested.filter((f) => !boundIds.has(f.file_id)),
					);
					const track = !!writeTarget && (!session || !(await this.usageLimits.isMember(session.subject_id)));
					const submit = () => {
						onProviderSend?.();
						return this.gateway.sendMessage(sessionId, sendInput);
					};
					// Inbox 的受理 ID 不能建立或替换本页主消息的本机授权。
					const send = sendInput.delivery
						? submit
						: () => this.writeProof.send(sessionId, sendInput.text, track, submit);
					let turn: Omit<AcceptedTurn, "eventIds"> | undefined;
					const dispatch = async (startsTurn: boolean) => {
						if (startsTurn) turn = this.turnBeforeSend(sessionId, rest.clientMessageId);
						const accepted = await send();
						if (!startsTurn && sendInput.delivery === "next_turn")
							this.streams.expectQueued(sessionId, accepted.event_ids);
						return accepted;
					};
					const result = await this.sendWithMounts(
						sessionId,
						mounts,
						() => this.usageLimits.runSend(sessionId, sendInput, recordTurn, dispatch, authorize, origin),
						bound,
						authorize,
					);
					if (turn) this.streams.acceptTurn(sessionId, { ...turn, eventIds: result.event_ids });
					await this.sessionIndex.touch(sessionId);
					return result;
				},
				origin,
			),
		);
	}

	async interrupt(sessionId: string, authorize?: () => Promise<void>) {
		await this.mutations.run(sessionId, async () => {
			await authorize?.();
			this.stopping.set(sessionId, (this.stopping.get(sessionId) ?? 0) + 1);
			this.deviceOutputs.get(sessionId)?.abort();
			try {
				await this.local.interrupt(sessionId, () => this.gateway.interrupt(sessionId));
			} finally {
				const count = (this.stopping.get(sessionId) ?? 1) - 1;
				if (count) this.stopping.set(sessionId, count);
				else this.stopping.delete(sessionId);
			}
		});
	}

	async delete(sessionId: string, authorize?: () => Promise<void>) {
		return this.mutations.exclusive(sessionId, async (drain) => {
			await authorize?.();
			const result = await this.deleteSession.remove(sessionId, drain);
			this.writeProof.forget(sessionId);
			return result;
		});
	}

	async archive(sessionId: string, authorize?: () => Promise<void>) {
		return this.mutations.run(sessionId, async () => {
			await authorize?.();
			if ((await this.gateway.archiveSession(sessionId)) === "not_found") {
				await this.messageSync.messages.deleteSession(sessionId);
				await this.memberUsage.markDeleted(sessionId, { remoteMissing: true });
				return;
			}
			await this.sessionIndex.setStatus(sessionId, "archived");
		});
	}

	/** 读取当前身份的会话索引；先对过期 running 行做 Provider 对账，保证侧栏兜底状态可信。 */
	async listAgents(subjectId: string) {
		return await this.sessionIndex.listAgentsForSubject(subjectId);
	}

	async listPage(subjectId: string, query: SessionDirectoryQuery = {}) {
		const page = await this.sessionIndex.pageForSubject(subjectId, query);
		if (await this.reconcileStaleRunning(page.data)) return await this.sessionIndex.pageForSubject(subjectId, query);
		return page;
	}

	async list(subjectId: string, options: { agentSlug?: string; limit?: number } = {}) {
		const sessions = await this.sessionIndex.listForSubject(subjectId, options);
		if (await this.reconcileStaleRunning(sessions)) return await this.sessionIndex.listForSubject(subjectId, options);
		return sessions;
	}

	async events(
		sessionId: string,
		options: { afterId?: string; pageToken?: string; limit?: number; signal?: AbortSignal } = {},
		checkWaiting = false,
	) {
		const page = await this.messageSync.events(sessionId, options);
		if (!checkWaiting || options.signal?.aborted) return page;
		const events = await this.history.markWaitingInputs(sessionId, page.events, this.RECONCILE_TIMEOUT_MS);
		return { ...page, events };
	}

	threads(sessionId: string, options: { pageToken?: string; limit?: number; signal?: AbortSignal } = {}) {
		return this.gateway.listThreads(sessionId, options);
	}

	threadEvents(
		sessionId: string,
		threadId: string,
		options: { pageToken?: string; limit?: number; signal?: AbortSignal } = {},
	) {
		return this.gateway.listThreadEvents(sessionId, threadId, options);
	}

	localTools(sessionId: string) {
		return this.mutations.run(sessionId, () => this.local.list(sessionId));
	}

	submitLocalToolOutput(sessionId: string, output: LocalToolOutput, authorize: () => Promise<void>) {
		return this.mutations.run(sessionId, () => this.local.submit(sessionId, output, authorize));
	}

	/** 此入口只由受信设备宿主调用，原始调用核验通过后才原子占用队列中的回填权。 */
	submitDeviceResult(
		sessionId: string,
		output: LocalToolOutput,
		authorize: () => Promise<void>,
		reserve: () => boolean,
	) {
		return this.mutations.run(sessionId, async () => {
			if (this.deviceOutputs.has(sessionId) || this.stopping.has(sessionId))
				throw new KitError("conflict", "设备回填或中断正在进行");
			const control = new AbortController();
			this.deviceOutputs.set(sessionId, control);
			const ensureActive = () => {
				if (control.signal.aborted) throw new KitError("conflict", "设备回填已中断");
			};
			try {
				return await this.streams.use(sessionId, async () => {
					if (await this.usageLimits.functionSubmission(sessionId, output))
						throw new KitError("conflict", "设备调用已提交，请核对原回执");
					return this.usageLimits.runFunctionOutput(
						sessionId,
						output,
						() => {
							ensureActive();
							if (!reserve()) throw new KitError("conflict", "设备回填已被占用或已失效");
							return this.gateway.sendFunctionOutput(sessionId, output);
						},
						async () => {
							await authorize();
							ensureActive();
						},
					);
				});
			} finally {
				this.deviceOutputs.delete(sessionId);
			}
		});
	}

	clarifications(sessionId: string) {
		return this.mutations.run(sessionId, () => this.local.listClarifications(sessionId));
	}

	submitClarification(sessionId: string, response: ClarificationResponse, authorize: () => Promise<void>) {
		return this.mutations.run(sessionId, () => this.local.submitClarification(sessionId, response, authorize));
	}

	toolApprovals(sessionId: string) {
		return this.streams.use(sessionId, () => this.approvals.list(sessionId));
	}

	respondToolApproval(sessionId: string, decision: ToolApprovalDecision, authorize?: () => Promise<void>) {
		return this.mutations.run(sessionId, () =>
			this.streams.use(sessionId, () => this.approvals.respond(sessionId, decision, authorize)),
		);
	}

	download(fileId: string) {
		return this.gateway.downloadFile(fileId);
	}

	async upload(input: { filename: string; bytes: Uint8Array; mimeType?: string }) {
		const info = await this.gateway.uploadFile(input);
		this.metrics.count("kit_uploads_total", { gateway: this.gateway.mode });
		return info;
	}

	async *openStream(
		sessionId: string,
		options: { after?: string; signal?: AbortSignal } = {},
	): AsyncGenerator<SseFrame> {
		this.activeStreams += 1;
		this.metrics.gauge("kit_sse_streams_active", this.activeStreams);
		try {
			yield* this.streams.frames(sessionId, options);
		} finally {
			this.activeStreams -= 1;
			this.metrics.gauge("kit_sse_streams_active", this.activeStreams);
		}
	}

	async closeStreams() {
		await Promise.all([this.streams.close(), ...this.pendingOps]);
	}

	/**
	 * 附件必须先过 provider 扫描才能绑定会话：未就绪就建会话会被 provider 拒（错误还很难懂）。
	 * 有界等待 → 超时抛 409 `conflict`（retryable），由客户端按 `retryable` 重试，而不是把
	 * provider 的原始报错甩给用户。实测扫描 15~20s（docs/research/bailian-session-file-mount.md）。
	 */
	private async waitForFilesReady(files: AttachmentRef[]): Promise<void> {
		const deadline = Date.now() + this.fileScanTimeoutMs;
		const pending = new Map(files.map((f) => [f.file_id, "checking"]));
		while (pending.size > 0) {
			for (const fileId of [...pending.keys()]) {
				const info = await this.gateway.fileStatus(fileId);
				if (info.available) pending.delete(fileId);
				else pending.set(fileId, info.status ?? "checking");
			}
			if (pending.size === 0) return;
			const remaining = deadline - Date.now();
			if (remaining <= 0) {
				const detail = [...pending.entries()].map(([id, status]) => `${id}(${status})`).join(", ");
				throw new KitError("conflict", `附件仍在处理中，请稍后重试：${detail}`, { retryable: true });
			}
			await new Promise((resolve) => setTimeout(resolve, Math.min(500, remaining)));
		}
	}

	private detailStatusOf(info: GatewaySessionInfo): string | null {
		if (info.status === "running" || info.status === "rescheduling") return "running";
		if (info.status === "idle") return info.stop_reason?.type === "requires_action" ? "requires_action" : "idle";
		return info.status === "failed" ? "failed" : null;
	}

	private async reconcileOne(sessionId: string): Promise<boolean> {
		const inflight = this.reconcileInflight.get(sessionId);
		if (inflight) return inflight;
		const run = (async () => {
			this.reconcileCheckedAt.set(sessionId, Date.now());
			try {
				const timeout = new Promise<null>((resolve) => {
					const timer = setTimeout(() => resolve(null), this.RECONCILE_TIMEOUT_MS);
					timer.unref();
				});
				const info = await Promise.race([this.gateway.getSession(sessionId), timeout]);
				if (!info) return false;
				const next = this.detailStatusOf(info);
				if (!next || next === "running") return false;
				const history = createEventBufferRegistry();
				history.seed(sessionId, await this.history.readSessionHistory(sessionId));
				if (
					this.streams.isTracking(sessionId) ||
					this.runtime.project(history.ensure(sessionId), undefined).status === "running"
				)
					return false;
				return await this.sessionIndex.setStatusIfRunning(sessionId, next);
			} catch {
				return false;
			} finally {
				this.reconcileInflight.delete(sessionId);
			}
		})();
		this.reconcileInflight.set(sessionId, run);
		return run;
	}

	private async reconcileStaleRunning(sessions: SessionSummary[]): Promise<boolean> {
		const now = Date.now();
		const stale = sessions.filter(
			(s) =>
				s.status === "running" &&
				!this.streams.isTracking(s.session_id) &&
				s.last_event_at !== undefined &&
				now - Date.parse(s.last_event_at) >= this.STALE_RUNNING_MS &&
				now - (this.reconcileCheckedAt.get(s.session_id) ?? 0) >= this.RECONCILE_RECHECK_MS,
		);
		if (!stale.length) return false;
		const results = await Promise.all(stale.map((s) => this.reconcileOne(s.session_id)));
		return results.some(Boolean);
	}

	/**
	 * 运行时挂载的路径解析：与创建时挂载共用 `/mnt/session/uploads` 前缀，并把会话已有
	 * 挂载路径并入去重集合，避免同名覆盖（重名自动 `-2`）。解析后等待扫描就绪。
	 */
	private async prepareMounts(sessionId: string, attachments: AttachmentRef[]): Promise<AttachmentRef[]> {
		const existing = new Set(
			(await this.sessionIndex.get(sessionId))?.files.flatMap((f) => (f.mount_path ? [f.mount_path] : [])),
		);
		const mounts = resolveMounts(attachments, DEFAULT_MOUNT_PREFIX, existing);
		if (mounts.length) await this.waitForFilesReady(mounts);
		return mounts;
	}

	/**
	 * 挂载跟随消息发送（实测 2026-11-02，docs/research/bailian-session-file-mount.md）：
	 * 先把附件逐个挂进运行中 sandbox，再执行发送；成功后并入本地索引（provider 不回显
	 * 运行时挂载，`GET /sessions/:id` 无 resource 记录），**发送失败自动卸载回滚**，
	 * 避免留下无消息对应的孤儿挂载。`bound` 是已随建会话挂载的附件：不重复挂载、失败
	 * 不回滚（绑定制早于本条消息），但同样随消息落关联——新建会话首条消息的附件卡靠它。
	 */
	private async sendWithMounts<T extends { event_ids: string[] }>(
		sessionId: string,
		mounts: AttachmentRef[],
		run: () => Promise<T>,
		bound: AttachmentRef[] = [],
		authorize?: () => Promise<void>,
	): Promise<T> {
		if (!mounts.length && !bound.length) return run();
		const mounted: { resourceId: string; file: AttachmentRef }[] = [];
		try {
			for (const file of mounts) {
				await authorize?.();
				const result = await this.gateway.mountSessionResource(sessionId, {
					fileId: file.file_id,
					mountPath: file.mount_path as string,
				});
				mounted.push({ resourceId: result.resourceId, file: { ...file, mount_path: result.mountPath } });
			}
			const result = await run();
			await this.sessionIndex.appendFiles(
				sessionId,
				mounted.map((m) => m.file),
			);
			// 附件↔消息按发送响应 event_ids 落关联：provider 不回显运行时挂载，刷新后
			// 历史气泡的附件展示只能靠这条本地索引（event_ids 与乐观气泡 ack 匹配同一来源）。
			if (result.event_ids.length)
				await this.sessionIndex.appendMessageFiles(sessionId, {
					event_ids: result.event_ids,
					files: [...bound, ...mounted.map((m) => m.file)],
				});
			return result;
		} catch (error) {
			await Promise.allSettled(mounted.map((m) => this.gateway.unmountSessionResource(sessionId, m.resourceId)));
			throw error;
		}
	}

	/**
	 * 建会话后逐个运行时挂载（创建载荷不带文件，实测创建时 file_resource 不物化）。
	 * 挂载失败视为建会话失败：回滚已挂载资源、删除刚建的 provider 会话，避免留下无附件会话。
	 */
	private async mountAfterCreate(
		sessionId: string,
		mounts: AttachmentRef[],
		authorize?: () => Promise<void>,
	): Promise<AttachmentRef[]> {
		const mounted: { resourceId: string; file: AttachmentRef }[] = [];
		try {
			for (const file of mounts) {
				await authorize?.();
				const result = await this.gateway.mountSessionResource(sessionId, {
					fileId: file.file_id,
					mountPath: file.mount_path as string,
				});
				mounted.push({ resourceId: result.resourceId, file: { ...file, mount_path: result.mountPath } });
			}
		} catch (error) {
			await Promise.allSettled(mounted.map((m) => this.gateway.unmountSessionResource(sessionId, m.resourceId)));
			await this.gateway.deleteSession(sessionId).catch(() => undefined);
			throw error;
		}
		return mounted.map((m) => m.file);
	}
}
