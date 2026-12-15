import { AbortScope } from "../internal/abort-scope.ts";
import { KitError, mergeEventSnapshots, reconcileSnapshotHistory, type SessionEvent } from "../protocol/index.ts";
import type { ChatProvider, EventQueryOptions, StreamSessionOptions } from "../providers/contract.ts";
import { accessError } from "./access-error.ts";
import { sleep } from "./reconnect.ts";

const RETRY_DELAYS = [500, 1000, 2000];
const MAX_BUFFERED_EVENTS = 1024;
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
type Boundary = Pick<EventQueryOptions, "afterId" | "createdAtGte">;

// 未完成事件可能在建连期间以同一 ID 更新，必须将其包含在补拉区间中。
function boundaryOf(history: SessionEvent[]): Boundary {
	if (history.some((event) => !event.event_id)) return {};
	const open = history.findIndex((event) => event.metadata?.event_status === "in_progress");
	const afterId = open < 0 ? history.at(-1)?.event_id : history[open - 1]?.event_id;
	const createdAtGte = (open < 0 ? history.at(-1) : history[open])?.created_at;
	if (
		!createdAtGte ||
		!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(createdAtGte) ||
		!Number.isFinite(Date.parse(createdAtGte))
	)
		return {};
	return { afterId, createdAtGte };
}

// 先合并候选，发布前再与可见快照核对。兼容包含边界的增量、重复分页以及忽略过滤条件的全量响应。
function mergePages(history: SessionEvent[], delta: SessionEvent[]) {
	const events = [...history];
	const positions = new Map<string, number>();
	for (const [i, event] of events.entries()) if (event.event_id) positions.set(event.event_id, i);
	for (const event of delta) {
		const position = event.event_id ? positions.get(event.event_id) : undefined;
		if (position === undefined) {
			if (event.event_id) positions.set(event.event_id, events.length);
			events.push(event);
		} else events[position] = mergeEventSnapshots(events[position], event);
	}
	return events;
}

function pageQuery(boundary: Boundary, pageToken?: string) {
	return {
		limit: 100,
		pageToken,
		...(!pageToken && boundary.afterId ? { afterId: boundary.afterId } : {}),
		...(boundary.createdAtGte ? { createdAtGte: boundary.createdAtGte } : {}),
	};
}

async function readHistory(
	listEvents: NonNullable<ChatProvider["listEvents"]>,
	sessionId: string,
	scope: AbortScope,
	boundary: Boundary = {},
) {
	const deadline = setTimeout(
		() => scope.fail(new KitError("provider_error", "读取会话历史超时", { retryable: true })),
		30_000,
	);
	try {
		const events: SessionEvent[] = [];
		const seen = new Set<string>();
		let pageToken: string | undefined;
		do {
			scope.check();
			const page = await scope.wait(listEvents(sessionId, { ...pageQuery(boundary, pageToken), signal: scope.signal }));
			if (!Array.isArray(page?.data) || page.data.some((event) => typeof event?.type !== "string"))
				throw new KitError("provider_error", "后端会话历史格式无效");
			events.push(...page.data);
			const next = page.next_page_token;
			if (next != null && (typeof next !== "string" || !next || seen.has(next)))
				throw new KitError("provider_error", "会话历史分页游标无效或重复");
			if (next != null) seen.add(next);
			pageToken = next ?? undefined;
		} while (pageToken);
		return events;
	} finally {
		clearTimeout(deadline);
	}
}

async function retrySnapshots(
	attempt: AbortScope,
	tryCommit: () => Promise<boolean>,
	conflict?: (exhausted: boolean) => void,
) {
	try {
		if (await tryCommit()) return;
		conflict?.(false);
		for (const delay of RETRY_DELAYS) {
			await sleep(delay, attempt.signal);
			if (await tryCommit()) return;
		}
		conflict?.(true);
	} catch (error) {
		// 完成快照已原子发布时，忽略被它取消的补查。超时与权限拒绝必须交给外层处理。
		if (attempt.signal.reason !== snapshotCommitted) throw error;
	} finally {
		attempt.dispose();
	}
}

const snapshotCommitted = Symbol("snapshotCommitted");

/** 历史与订阅并行。首份历史只用于展示，补齐订阅前的空档并合并实时快照后才开放发送。 */
export async function streamWithSessionHistory(
	client: ChatProvider,
	sessionId: string,
	handlers: StreamSessionOptions,
	onHistory: (events: SessionEvent[]) => void,
	historyOnly = false,
	recovery?: {
		inProgress?: () => SessionEvent[];
		register: (refresh: (cursor?: string | null) => void) => void;
		conflict: (exhausted: boolean) => void;
	},
): Promise<void> {
	if (!client.listEvents) {
		if (historyOnly) throw new KitError("invalid_request", "此会话接入未配置历史分页");
		return client.stream(sessionId, handlers);
	}
	const listEvents = client.listEvents.bind(client);
	const scope = new AbortScope(handlers.signal);
	let rebuild = !handlers.after;
	let reset = false;
	let ready = false;
	let loading: Promise<void> | undefined;
	let onCompletion: (() => void) | undefined;
	let done: Parameters<NonNullable<StreamSessionOptions["onDone"]>>[0] | undefined;
	const pending: { event: SessionEvent; cursor?: string }[] = [];
	let bytes = 0;
	const encoder = new TextEncoder();

	let initial =
		rebuild && !historyOnly
			? readHistory(listEvents, sessionId, scope)
					.then((events) => {
						scope.check();
						const history = mergePages([], events);
						if (!reset) onHistory(history);
						return history;
					})
					.catch((error: unknown) => scope.fail(error))
			: undefined;

	async function rebuildHistory(info: Parameters<NonNullable<StreamSessionOptions["onReady"]>>[0]) {
		const preview = await initial;
		initial = undefined;
		scope.check();
		const baseline = !reset && preview ? preview : [];
		const boundary = boundaryOf(baseline);
		const visible = recovery?.inProgress?.() ?? [];
		let history = baseline;
		const attempt = new AbortScope(scope.signal);
		function commit(): boolean {
			scope.check();
			let updates: ReturnType<typeof reconcileSnapshotHistory>;
			try {
				updates = reconcileSnapshotHistory(history, pending);
				// 两次 HTTP 查询可能落在不同副本。只有最终候选能证明生命周期推进才覆盖正在展示的正文。
				if (visible.length) reconcileSnapshotHistory(visible, updates);
			} catch (error) {
				// 仅在客户端缓冲区处理无共同版本号的冲突，服务端写操作仍严格校验。
				if (!(error instanceof KitError) || error.code !== "provider_error") throw error;
				return false;
			}
			const cursor = pending.at(-1)?.cursor ?? info.cursor;
			onCompletion = undefined;
			pending.length = 0;
			bytes = 0;
			rebuild = false;
			handlers.onReset?.();
			for (const update of updates) handlers.onEvent?.(update.event, update.cursor);
			handlers.onReady?.({ ...info, cursor, replayed: updates.length });
			attempt.fail(snapshotCommitted);
			return true;
		}
		// 无时间时发全量请求。有稳定 ID 的首轮结果仍可去重合并，避免副本落后造成闪退。
		const retained = baseline.every((event) => event.event_id) ? baseline : [];
		await retrySnapshots(
			attempt,
			async () => {
				const delta = await readHistory(listEvents, sessionId, attempt, boundary);
				attempt.check();
				history = mergePages(retained, delta);
				if (commit()) return true;
				// 订阅继续推进，明确完成的事件可以提前结束退避或取消正在执行的补查。
				onCompletion = commit;
				return false;
			},
			recovery?.conflict,
		);
	}

	function startRebuild(info: Parameters<NonNullable<StreamSessionOptions["onReady"]>>[0]) {
		rebuild = true;
		onCompletion = undefined;
		loading = rebuildHistory(info).catch((error: unknown) => scope.fail(error));
	}

	try {
		if (historyOnly) {
			await rebuildHistory({ sessionId, replayed: 0 });
			return;
		}
		await scope.wait(
			client.stream(sessionId, {
				...handlers,
				signal: scope.signal,
				onReset() {
					scope.check();
					if (ready) throw new KitError("provider_error", "后端会话在订阅就绪后重置");
					reset = true;
					rebuild = true;
					pending.length = 0;
					bytes = 0;
				},
				onEvent(event, cursor) {
					scope.check();
					if (!rebuild) return handlers.onEvent?.(event, cursor);
					bytes += encoder.encode(JSON.stringify(event)).byteLength;
					if (pending.length >= MAX_BUFFERED_EVENTS || bytes > MAX_BUFFERED_BYTES)
						throw new KitError("provider_error", "读取历史期间实时事件缓冲超限", { retryable: true });
					pending.push({ event, cursor });
					if (event.metadata?.event_status === "completed") onCompletion?.();
				},
				onReady(info) {
					scope.check();
					if (ready || info.sessionId !== sessionId) throw new KitError("provider_error", "后端会话订阅的就绪信号无效");
					ready = true;
					recovery?.register((cursor) =>
						startRebuild({ sessionId, replayed: 0, cursor: pending.at(-1)?.cursor ?? cursor ?? info.cursor }),
					);
					if (rebuild) startRebuild(info);
					else handlers.onReady?.(info);
				},
				onDone(info) {
					done = info;
				},
			}),
		);
		if (loading) await scope.wait(loading);
		scope.check();
		if (done) handlers.onDone?.(done);
	} catch (error) {
		if (accessError(error)) scope.fail(error);
		// SSE 先失败仍允许独立的首份历史落地。并发的权限拒绝优先于可重试的传输错误。
		if (initial) await initial;
		throw accessError(scope.signal.reason) ?? error;
	} finally {
		scope.dispose();
	}
}
