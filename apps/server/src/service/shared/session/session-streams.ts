import { createHash } from "node:crypto";
import { createTurnInputTracker } from "@openagentkit/sdk/chat";
import {
	type Inbox,
	isProviderRunning,
	isSessionRemovedStatus,
	KitError,
	reconcileSnapshotHistory,
	type SessionEvent,
	type SseFrame,
	sessionStatusOf,
	threadIdOf,
} from "@openagentkit/sdk/protocol";
import { sessionEventError } from "../../../gateway/shared/session-event-error.ts";
import type { GatewaySessionInfo, ProviderGateway } from "../../../gateway/types.ts";
import type { EventBufferRegistry, EventChange } from "../../../utils/event-buffer.ts";
import { createLiveEventJournal } from "../../../utils/live-event-journal.ts";
import type { SessionHistoryService } from "./session-history.ts";
import type { SessionIndexService } from "./session-index.ts";
import type { AcceptedTurn, SessionRuntimeService } from "./session-runtime.ts";

function keepsLiveSource(status: string | undefined) {
	return status === "running" || status === "requires_action";
}

const inputHash = (id: string) => createHash("sha256").update(id).digest("hex");
const MAX_QUEUE_FRAMES = 1024;
const MAX_QUEUE_BYTES = 8 * 1024 * 1024;
const DETACHED_TIMEOUT_MS = 30 * 60_000;
// Provider 在两轮之间会先发 idle，再推送排队项和新的 running。
const QUEUE_HANDOFF_MS = 30_000;
const eventSize = (event: SessionEvent) => new TextEncoder().encode(JSON.stringify(event)).byteLength;

function deferred() {
	let resolve!: () => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<void>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	void promise.catch(() => {});
	return { promise, resolve, reject };
}

function streamError(error: unknown): KitError {
	return sessionEventError(error, {
		transient: "上游事件连接中断，请重新连接",
		permanent: "上游事件连接被拒绝或协议不兼容",
	});
}

function statusOfInfo(info: GatewaySessionInfo): string | undefined {
	if (info.status === "running" || info.status === "rescheduling") return "running";
	if (info.status === "idle") return info.stop_reason?.type === "requires_action" ? "requires_action" : "idle";
	return info.status === "failed" ? "failed" : undefined;
}

function* replayFrames(
	sessionId: string,
	cursor: string,
	replay: EventChange[] | undefined,
	after?: string,
): Generator<SseFrame> {
	if (!replay) yield { type: "reset", data: { session_id: sessionId } };
	for (const change of replay ?? []) yield { type: "event", data: change.event, cursor: change.cursor };
	yield {
		type: "ready",
		data: { session_id: sessionId, after: after ?? null, replayed: replay?.length ?? 0, cursor },
	};
}

/** 生命周期与上游连接一致。与缓冲区共用事件身份，不保存正文。 */
class QueueHandoff {
	private readonly waiting = new Set<string>();
	private readonly resolved = new Set<string>();
	private afterEnd = false;
	queuedEvent?: string;
	reads = 0;

	get awaitingStart() {
		return this.reads > 0 || this.waiting.size > 0 || !!this.queuedEvent;
	}

	begin(status: string | undefined) {
		// 连接可能恰好建立在两轮之间，首帧是等待项，旧轮的终态不会再次推送。
		this.afterEnd = status === "idle" || status === "failed";
	}

	expect(id: string) {
		// HTTP 回执可能晚于实际投递或撤回。
		if (!this.resolved.has(id)) this.waiting.add(id);
	}

	resolveInput(id: string) {
		this.waiting.delete(id);
		this.resolved.add(id);
	}

	observe(event: SessionEvent, ended: boolean) {
		if (threadIdOf(event)) return;
		if (ended) this.afterEnd = true;
		const id = event.event_id;
		if (event.type !== "message" || event.role !== "user" || !id || this.resolved.has(id)) return;
		if (event.metadata?.ma_delivery === "pending") return this.expect(id);
		const queued = this.waiting.has(id) || event.metadata?.kit_delivery === "next_turn";
		this.resolveInput(id);
		if (event.metadata?.ma_delivery === "canceled") return;
		// running 与第一条用户消息顺序不限。锁定首条已投递输入，同轮补充不能替换本轮身份。
		if (this.afterEnd && queued && event.metadata?.kit_delivery !== "steer") this.queuedEvent ??= id;
		this.afterEnd = false;
	}

	restore(events: SessionEvent[], runtime: SessionRuntimeService, status: string | undefined) {
		// 重新按历史顺序计算当前轮。保留只有 HTTP 回执的等待项和已撤回记录。
		const history = new QueueHandoff();
		if (!events.some((event) => event.type === "session_status")) history.begin(status);
		for (const event of events) {
			const ended = !threadIdOf(event) && runtime.eventEnded(event);
			if (ended) history.queuedEvent = undefined;
			history.observe(event, ended);
		}
		for (const id of history.resolved) this.resolveInput(id);
		for (const id of history.waiting) this.expect(id);
		this.afterEnd = history.afterEnd;
		this.queuedEvent ??= history.queuedEvent;
	}
}

/** 同一会话的订阅者和执行中的写操作共用上游连接、实时游标和历史水合状态。 */
class SessionPump {
	// 水合会替换历史缓冲区，但不会撤销此连接已经看见的主轮终态。
	endedTurns = 0;
	endedInputHash?: string | null;
	// 纯订阅不主动水合。主轮运行和结束时间仅用于排除明显过期的终态重放。
	liveRunAt?: number;
	private liveEndAt = -Infinity;
	resuming = false;
	readonly controller = new AbortController();
	readonly connected = deferred();
	readonly journal = createLiveEventJournal();
	references = 0;
	terminal = false;
	hydrated = false;
	hydration?: Promise<void>;
	error?: KitError;
	lastStatus?: string;
	readonly queue = new QueueHandoff();
	inputs = createTurnInputTracker();
	detachTimer?: ReturnType<typeof setTimeout>;

	constructor(readonly sessionId: string) {
		this.controller.signal.addEventListener(
			"abort",
			() => this.connected.reject(new DOMException("已取消", "AbortError")),
			{ once: true },
		);
	}

	acceptLiveEnd(event: SessionEvent) {
		const at = Date.parse(event.created_at ?? "");
		if (at <= this.liveEndAt || at < (this.liveRunAt ?? -Infinity)) return false;
		if (Number.isFinite(at)) this.liveEndAt = at;
		return true;
	}

	async waitForConnection(signal?: AbortSignal) {
		if (!signal) return this.connected.promise;
		let cancel!: () => void;
		const cancelled = new Promise<void>((resolve) => {
			cancel = resolve;
		});
		signal.addEventListener("abort", cancel, { once: true });
		try {
			if (!signal.aborted) await Promise.race([this.connected.promise, cancelled]);
		} finally {
			signal.removeEventListener("abort", cancel);
		}
	}
}

/** 每个 SSE 订阅独占自己的有界队列和心跳定时器。 */
class SessionSubscription {
	private readonly queue: { change: EventChange; bytes: number }[] = [];
	private totalBytes = 0;
	private error?: KitError;
	private wake?: () => void;
	private readonly poke = () => this.wake?.();
	private readonly unsubscribe: () => void;
	private readonly timer: ReturnType<typeof setInterval>;

	constructor(
		private readonly pump: SessionPump,
		private readonly interval: number,
		private readonly signal?: AbortSignal,
	) {
		this.unsubscribe = pump.journal.subscribe((change) => this.enqueue(change));
		this.timer = setInterval(this.poke, interval);
		signal?.addEventListener("abort", this.poke, { once: true });
	}

	private enqueue(change?: EventChange) {
		if (change && !this.error) {
			const bytes = eventSize(change.event);
			if (this.queue.length >= MAX_QUEUE_FRAMES || this.totalBytes + bytes > MAX_QUEUE_BYTES) {
				this.error = new KitError("provider_error", "客户端读取事件过慢，请重新连接", { retryable: true });
			} else {
				this.totalBytes += bytes;
				this.queue.push({ change, bytes });
			}
		}
		this.poke();
	}

	async *liveFrames(): AsyncGenerator<SseFrame> {
		const { pump } = this;
		let lastActivity = Date.now();
		while (!this.signal?.aborted) {
			if (this.error) throw this.error;
			const entry = this.queue.shift();
			if (entry) {
				this.totalBytes -= entry.bytes;
				lastActivity = Date.now();
				yield { type: "event", data: entry.change.event, cursor: entry.change.cursor };
				continue;
			}
			if (pump.error) throw pump.error;
			if (pump.terminal) {
				yield {
					type: "done",
					data: {
						session_id: pump.sessionId,
						status: "terminated",
						last_event_id: pump.journal.lastEventId(),
						reason: "session_terminal",
						cursor: pump.journal.cursor(),
					},
				};
				return;
			}
			if (Date.now() - lastActivity >= this.interval) {
				lastActivity = Date.now();
				yield { type: "ping", data: { t: lastActivity } };
				continue;
			}
			await new Promise<void>((resolve) => {
				this.wake = resolve;
			});
		}
	}

	close() {
		clearInterval(this.timer);
		this.unsubscribe();
		this.signal?.removeEventListener("abort", this.poke);
	}
}

export type SettledTurn = string | { resumedTerminal: string };

interface EndedInputWrite {
	previous: string | null | undefined;
	hash: string;
	saving?: Promise<void>;
}

export interface SessionStreamsOptions {
	endedInputs?: Pick<SessionIndexService, "lastEndedInputHash" | "saveEndedInputHash">;
	/**
	 * 非线程 session_status 归一后的回调（running/requires_action/failed/idle）。
	 * live 事件逐条触发，水合后按历史终态触发一次。
	 * settled 只在实时事件把本回合从 running 带离时为 true，水合不封存代号。
	 */
	onStatus?: (sessionId: string, status: string, settled: boolean) => void;
	/** 实时帧进入 idle 或 failed。审批挂起本身不入队；挂起后继续跟踪，结束后的 idle/failed 仍入队。水合和 not_found 不调用。 */
	onLiveSettled?: (sessionId: string, status: "idle" | "failed", identity?: SettledTurn) => void;
	/** 仅实时帧把主会话标成删除或终止。打开时 getSession 已经是删除态不调用。 */
	onSessionRemoved?: (sessionId: string) => void;
}

/** 一个 Session 一条持久上游连接；消费者退出时释放，断流不伪造业务完成。 */
export class SessionStreams {
	private readonly pumps = new Map<string, SessionPump>();
	private readonly turns = new Map<string, AcceptedTurn>();
	// 只跟踪尚未落库的会话。连接关闭或重建前等待同一笔写入。
	private readonly pendingInputs = new Map<string, EndedInputWrite>();

	constructor(
		private readonly gateway: ProviderGateway,
		private readonly history: SessionHistoryService,
		private readonly buffers: EventBufferRegistry,
		private readonly runtime: SessionRuntimeService,
		private readonly pingIntervalMs: number,
		private readonly options: SessionStreamsOptions = {},
	) {}

	async close() {
		for (const pump of this.pumps.values()) this.stop(pump);
		this.turns.clear();
		await Promise.all([...this.pendingInputs.keys()].map((id) => this.flushEndedInput(id)));
	}

	/** 受理一笔新回合：pending turn 在 Provider 回显和终态证据到达前保持 running。 */
	acceptTurn(sessionId: string, turn: AcceptedTurn) {
		this.turns.set(sessionId, turn);
		const pump = this.pumps.get(sessionId);
		if (pump) this.project(pump);
	}

	/** 仅登记实际已受理的排队事件，不因幂等重放重新等待。 */
	expectQueued(sessionId: string, eventIds: string[]) {
		const pump = this.pumps.get(sessionId);
		if (!pump) return;
		for (const id of eventIds) pump.queue.expect(id);
	}

	removeQueued(sessionId: string, eventId: string) {
		this.pumps.get(sessionId)?.queue.resolveInput(eventId);
	}

	/** 不为轮询新建长连接。已有连接等本次读取结束，沿用原有的离页超时。 */
	async readInbox(sessionId: string, query: () => Promise<Inbox>) {
		const pump = this.pumps.get(sessionId);
		if (!pump || pump.controller.signal.aborted) return query();
		pump.queue.reads++;
		try {
			const inbox = await query();
			// 响应只属于发起读取时的连接。expect 会忽略已在查询期间投递或撤回的 ID。
			for (const item of inbox.items) pump.queue.expect(item.event_id);
			return inbox;
		} finally {
			pump.queue.reads--;
			if (this.pumps.get(sessionId) === pump) this.releaseWhenIdle(pump);
		}
	}

	private flushEndedInput(sessionId: string) {
		const write = this.pendingInputs.get(sessionId);
		const index = this.options.endedInputs;
		if (!write || !index) return;
		// 连续切轮时按同会话顺序保存，不阻塞 SSE。写失败保留未确认值，重连或关停时再核对。
		write.saving ??= (async () => {
			try {
				// 纯订阅首次看到完整轮次后才读旧值；null 表示已核实之前没有记录。
				if (write.previous === undefined) write.previous = await index.lastEndedInputHash(sessionId);
				while (write.previous !== undefined && write.previous !== write.hash) {
					const hash: string = write.hash;
					await index.saveEndedInputHash(sessionId, write.previous, hash);
					write.previous = hash;
				}
				this.pendingInputs.delete(sessionId);
			} finally {
				write.saving = undefined;
			}
		})();
		return write.saving;
	}

	private observeInput(pump: SessionPump, event: SessionEvent, ended: boolean) {
		if (!pump.hydrated && isProviderRunning(sessionStatusOf(event)))
			pump.liveRunAt ??= Date.parse(event.created_at ?? "");
		if (ended && !pump.hydrated) {
			// 重连可能只收到正在执行的旧轮尾部。看到分界后，才用连续流中完整的运行和回显。
			if (!pump.acceptLiveEnd(event)) return;
			const knownStart = !pump.resuming || pump.endedTurns > 1;
			if (knownStart && pump.liveRunAt !== undefined) this.rememberEndedInput(pump);
			pump.liveRunAt = undefined;
		} else if (ended) this.rememberEndedInput(pump);
		pump.inputs.observe(event, true);
	}

	private rememberEndedInput(pump: SessionPump) {
		const input = pump.inputs.current().inputEventId;
		if (!input) return;
		const { sessionId, endedInputHash: previous } = pump;
		const hash = inputHash(input);
		if (hash === previous) return;
		pump.endedInputHash = hash;
		if (!this.options.endedInputs) return;
		const write = this.pendingInputs.get(sessionId);
		if (write) write.hash = hash;
		else this.pendingInputs.set(sessionId, { previous, hash });
		void this.flushEndedInput(sessionId)?.catch(() => {
			console.error("[kit-server] 保存已结束主轮的输入摘要失败");
		});
	}

	private async restoreEndedInput(sessionId: string) {
		await this.flushEndedInput(sessionId);
		return (await this.options.endedInputs?.lastEndedInputHash(sessionId)) ?? null;
	}

	/** 水合时缺少投递标记的等待项可能早于主输入，也可能已撤回。仅排除已核实的等待项和撤回。 */
	private recheckInput(sessionId: string, pending?: ReadonlySet<string>) {
		const inputs = createTurnInputTracker();
		let excluded = false;
		for (const event of this.buffers.get(sessionId)?.events ?? []) {
			if (
				event.type === "message" &&
				event.role === "user" &&
				!threadIdOf(event) &&
				event.event_id &&
				(pending?.has(event.event_id) || event.metadata?.ma_delivery === "canceled")
			) {
				excluded = true;
				continue;
			}
			inputs.observe(event);
		}
		return excluded ? inputs.current().inputEventId : undefined;
	}

	/** 请求入口同步记录，覆盖首次鉴权、等待订阅、水合及挂载附件期间的切轮。 */
	watchTurn(
		sessionId: string,
		expectedTurnId?: string,
		expectedTurnBoundary?: string | null,
		expectedTurnInputId?: string,
	) {
		let pump = this.pumps.get(sessionId);
		const ended = pump?.endedTurns ?? 0;
		return {
			expectedTurnId,
			expectedTurnBoundary,
			expectedTurnInputId,
			// 历史已丢失终态时，只能借用同一连接、已看到相同末条候选输入的连续观察。
			observedInput: (latest: string) => {
				const observed = pump?.inputs.current();
				return observed?.latestInputId === latest ? observed.inputEventId : undefined;
			},
			// 无订阅的请求也要在等待连接就绪和读历史前绑定，已有连接被替换时不得转移目标。
			bind: () => {
				pump ??= this.pumps.get(sessionId);
			},
			unchanged: (pending?: ReadonlySet<string>) => {
				if (!pump || pump !== this.pumps.get(sessionId) || pump.controller.signal.aborted || pump.endedTurns !== ended)
					return false;
				const seen = pump.inputs.current();
				const observed = seen.inputEventId ?? (seen.latestInputId && this.recheckInput(sessionId, pending));
				const target = expectedTurnInputId ?? observed;
				// 原位复用状态且新轮回显迟到时，历史与上一轮完全相同。摘要只能否定旧目标。
				if (target && pump.endedInputHash === inputHash(target)) return false;
				return !expectedTurnInputId || observed === expectedTurnInputId;
			},
		};
	}

	/** 当前 Session 是否有活跃订阅者；无订阅时索引 running 可能已落后于 Provider 终态。 */
	hasSubscribers(sessionId: string) {
		return (this.pumps.get(sessionId)?.references ?? 0) > 0;
	}

	/** 仅已有运行证据的订阅可代替侧栏对陈旧 running 记录的独立对账。 */
	isTracking(sessionId: string) {
		const pump = this.pumps.get(sessionId);
		return !!pump && !pump.error && (pump.hydrated || !!this.buffers.get(sessionId)?.latestStatus);
	}

	/** 重连的实时流可能只有历史末尾几帧。查询复用已有连接的水合过程，不为轮询新建连接。 */
	readWithExistingStream<T>(sessionId: string, query: () => Promise<T>): Promise<T> {
		const pump = this.pumps.get(sessionId);
		return pump && !pump.hydrated ? this.use(sessionId, query) : query();
	}

	async use<T>(sessionId: string, action: () => Promise<T>, origin?: { bind(): void }): Promise<T> {
		const lease = this.acquire(sessionId);
		try {
			const pump = lease.pump;
			origin?.bind();
			await pump.connected.promise;
			if (pump.error) throw pump.error;
			if (pump.terminal) throw new KitError("conflict", "会话已终止");
			pump.hydration ??= this.hydrateRuntime(pump).catch((error: unknown) => {
				pump.hydration = undefined;
				throw error;
			});
			await pump.hydration;
			if (pump.error) throw pump.error;
			if (pump.terminal) throw new KitError("conflict", "会话已终止");
			return await action();
		} finally {
			lease.release();
		}
	}

	async *frames(sessionId: string, options: { after?: string; signal?: AbortSignal }): AsyncGenerator<SseFrame> {
		const lease = this.acquire(sessionId);
		let subscription: SessionSubscription | undefined;
		try {
			if (options.signal?.aborted) return;
			const { journal } = lease.pump;
			subscription = new SessionSubscription(lease.pump, this.pingIntervalMs, options.signal);
			const cursor = journal.cursor();
			const replay = journal.readAfter(options.after);
			await lease.pump.waitForConnection(options.signal);
			if (options.signal?.aborted) return;
			if (lease.pump.error) throw lease.pump.error;
			yield* replayFrames(sessionId, cursor, replay, options.after);
			yield* subscription.liveFrames();
		} catch (error) {
			if (!options.signal?.aborted) {
				const failure = streamError(error);
				yield { type: "error", data: { code: failure.code, message: failure.message, retryable: failure.retryable } };
			}
		} finally {
			subscription?.close();
			lease.release(options.signal?.reason);
		}
	}

	private async connect(pump: SessionPump) {
		try {
			const info = await this.gateway.getSession(pump.sessionId);
			if (pump.controller.signal.aborted) return;
			if (!info) throw new KitError("not_found", "会话不存在");
			pump.terminal = isSessionRemovedStatus(info.status);
			pump.lastStatus = statusOfInfo(info);
			pump.resuming = keepsLiveSource(pump.lastStatus);
			pump.queue.begin(pump.lastStatus);
			if (pump.terminal) pump.connected.resolve();
			else void this.consumeSource(pump);
		} catch (error) {
			if (pump.controller.signal.aborted) return;
			// Provider 明确返回会话不存在：索引里的 running 再也等不到终态，回正为 idle 免得侧栏常驻运行标记。
			if (error instanceof KitError && error.code === "not_found") {
				this.turns.delete(pump.sessionId);
				// settled=true 封存代号，但不走 onLiveSettled，故不入队。
				this.options.onStatus?.(pump.sessionId, "idle", true);
			}
			this.fail(pump, error);
		}
	}

	private async consumeSource(pump: SessionPump) {
		try {
			for await (const event of this.gateway.streamEvents(pump.sessionId, {
				signal: pump.controller.signal,
				onReady: pump.connected.resolve,
			})) {
				if (pump.controller.signal.aborted) return;
				this.acceptEvent(pump, event);
				if (
					pump.terminal ||
					(pump.references === 0 &&
						pump.lastStatus !== undefined &&
						!keepsLiveSource(pump.lastStatus) &&
						!pump.queue.awaitingStart)
				) {
					pump.journal.notify();
					this.endSource(pump);
					return;
				}
			}
			if (!pump.controller.signal.aborted)
				throw new KitError("provider_error", "上游事件流意外结束", { retryable: true });
		} catch (error) {
			if (!pump.controller.signal.aborted) this.fail(pump, error);
		}
	}

	private acceptEvent(pump: SessionPump, event: SessionEvent) {
		const isMainStatus = event.type === "session_status" && !threadIdOf(event);
		const removed = isMainStatus && isSessionRemovedStatus(sessionStatusOf(event));
		const becameRemoved = removed && !pump.terminal;
		if (removed) pump.terminal = true;
		const change = this.buffers.append(pump.sessionId, event);
		pump.journal.append(event);
		if (change) {
			const ended = !threadIdOf(change.event) && this.runtime.eventEnded(change.event);
			if (ended) pump.endedTurns++;
			this.observeInput(pump, change.event, ended);
			pump.queue.observe(change.event, ended);
		}
		if (becameRemoved) this.options.onSessionRemoved?.(pump.sessionId);
		if (isMainStatus || this.turns.has(pump.sessionId)) this.project(pump, false, true);
	}

	private fail(pump: SessionPump, error: unknown) {
		pump.error = streamError(error);
		pump.connected.reject(pump.error);
		pump.journal.notify();
		this.endSource(pump);
	}

	private endSource(pump: SessionPump) {
		pump.controller.abort();
		if (pump.references === 0) this.dispose(pump);
	}

	/** 写入及审批所需的运行态按需初始化，实时订阅已经独立开放。 */
	private async hydrateRuntime(pump: SessionPump) {
		const { sessionId } = pump;
		const before = (this.buffers.get(sessionId)?.events ?? []).map((event) => ({ event }));
		const pending: EventChange[] = [];
		let bytes = 0;
		let overflow = false;
		const unsubscribe = this.buffers.subscribe(sessionId, (change) => {
			if (!change || overflow) return;
			bytes += eventSize(change.event);
			overflow = pending.length >= MAX_QUEUE_FRAMES || bytes > MAX_QUEUE_BYTES;
			if (!overflow) pending.push(change);
		});
		try {
			const [history, endedInputHash] = await Promise.all([
				this.history.readSessionHistory(sessionId, pump.controller.signal),
				this.restoreEndedInput(sessionId),
			]);
			if (pump.error) throw pump.error;
			if (pump.terminal) throw new KitError("conflict", "会话已终止");
			pump.controller.signal.throwIfAborted();
			if (overflow) throw new KitError("provider_error", "校验会话状态期间实时事件缓冲超限", { retryable: true });
			const snapshots = reconcileSnapshotHistory(history, [...before, ...pending]);
			this.buffers.replace(
				sessionId,
				snapshots.map(({ event }) => event),
			);
			pump.queue.restore(this.buffers.ensure(sessionId).events, this.runtime, pump.lastStatus);
			// 完整历史包含此前的实时事件，重建跟踪器，保留读库过程中刚观察到的终态。
			pump.inputs = createTurnInputTracker();
			for (const { event } of snapshots) pump.inputs.observe(event);
			pump.endedInputHash ??= endedInputHash;
			pump.hydrated = true;
			this.project(pump, this.buffers.get(sessionId)?.latestStatus !== undefined, false);
		} finally {
			unsubscribe();
		}
	}

	/** 排队轮出队后才重连时，无法从空 Inbox 恢复用户回显。首次收尾用终态身份区分同步任务。 */
	private settledIdentity(pump: SessionPump): SettledTurn | undefined {
		if (pump.queue.queuedEvent || !pump.resuming) return pump.queue.queuedEvent;
		const end = this.buffers.get(pump.sessionId)?.latestStatus;
		return {
			resumedTerminal: end?.event_id && end.created_at ? `${end.event_id}:${end.created_at}` : pump.journal.cursor(),
		};
	}

	private project(pump: SessionPump, force = false, live = false) {
		const { sessionId } = pump;
		const { status, finished } = this.runtime.project(this.buffers.ensure(sessionId), this.turns.get(sessionId));
		if (finished) this.turns.delete(sessionId);
		const previous = pump.lastStatus;
		const changed = previous !== status;
		pump.lastStatus = status;
		const leftRunning = live && previous === "running" && status !== "running";
		if ((changed || force) && !pump.terminal) this.options.onStatus?.(sessionId, status, leftRunning);
		const terminalCopy =
			live &&
			!pump.terminal &&
			(status === "idle" || status === "failed") &&
			(previous === "running" || previous === "requires_action");
		if (terminalCopy) {
			this.options.onLiveSettled?.(sessionId, status, this.settledIdentity(pump));
			pump.resuming = false;
			pump.queue.queuedEvent = undefined;
		}
		// 排队切轮和等待审批的计时都不能提前结束下一轮的跟踪。
		if (live && changed && pump.references === 0 && (status === "running" || terminalCopy)) {
			if (pump.detachTimer) {
				clearTimeout(pump.detachTimer);
				pump.detachTimer = undefined;
			}
			this.armDetach(pump);
		}
	}

	private dispose(pump: SessionPump) {
		if (pump.detachTimer) clearTimeout(pump.detachTimer);
		if (this.pumps.get(pump.sessionId) !== pump) return;
		this.pumps.delete(pump.sessionId);
		this.buffers.drop(pump.sessionId);
	}

	private stop(pump: SessionPump) {
		pump.controller.abort();
		this.dispose(pump);
	}

	private armDetach(pump: SessionPump) {
		if (pump.detachTimer || pump.references > 0 || pump.terminal || pump.controller.signal.aborted) return;
		const running = keepsLiveSource(pump.lastStatus);
		if (!running && !pump.queue.awaitingStart) return;
		pump.detachTimer = setTimeout(
			() => {
				this.turns.delete(pump.sessionId);
				this.stop(pump);
			},
			running ? DETACHED_TIMEOUT_MS : QUEUE_HANDOFF_MS,
		);
		pump.detachTimer.unref?.();
	}

	private releaseWhenIdle(pump: SessionPump) {
		if (pump.references > 0) return;
		if (
			!pump.controller.signal.aborted &&
			!pump.terminal &&
			(keepsLiveSource(pump.lastStatus) || pump.queue.awaitingStart)
		) {
			this.armDetach(pump);
			return;
		}
		this.stop(pump);
	}

	private acquire(sessionId: string) {
		let pump = this.pumps.get(sessionId);
		if (!pump) {
			pump = new SessionPump(sessionId);
			this.pumps.set(sessionId, pump);
			void this.connect(pump);
		}
		pump.references += 1;
		if (pump.detachTimer) {
			clearTimeout(pump.detachTimer);
			pump.detachTimer = undefined;
		}
		let released = false;
		return {
			pump,
			release: (reason?: unknown) => {
				if (released) return;
				released = true;
				if (--pump.references > 0) return;
				// 最后一个订阅者的权限已撤销时立即断开，不能按普通离页保留待审批或本地调用的上游订阅。
				if (reason instanceof KitError && (reason.code === "unauthorized" || reason.code === "forbidden")) {
					this.turns.delete(sessionId);
					this.stop(pump);
					return;
				}
				this.releaseWhenIdle(pump);
			},
		};
	}
}
