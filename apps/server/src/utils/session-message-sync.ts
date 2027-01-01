import { randomUUID } from "node:crypto";
import { KitError } from "@openagentkit/sdk/protocol";
import {
	distinguishSyntheticIds,
	type ListedSessionMessage,
	listedMessageSettled,
} from "../gateway/session-messages.ts";
import type { ProviderGateway } from "../gateway/types.ts";
import type { SessionMessageJob, SessionMessageJobStore, SessionMessageTarget } from "../store/session-message-jobs.ts";
import {
	MESSAGE_STORE_UNCONFIGURED,
	type SessionMessageRow,
	type SessionMessageStore,
} from "../store/session-messages.ts";

const PAGE_LIMIT = 100;
const MAX_ATTEMPTS = 4;
const BACKOFF_MS = [10_000, 30_000, 60_000];
/** 后台分页上限，防止循环游标占住唯一执行位。 */
const MAX_BACKGROUND_PAGES = 10_000;
/** MongoDB 单文档上限 16MiB。留出字段名和其他属性，正文本身停在这之内。 */
const MESSAGE_MAX_BYTES = 15 * 1024 * 1024;

export interface SessionMessageSyncOptions {
	jobs: SessionMessageJobStore;
	messages: SessionMessageStore;
	gateway: Pick<ProviderGateway, "listMessagePage">;
	leaseMs?: number;
	messageMaxBytes?: number;
	now?: () => Date;
	epochs?: {
		publish(sessionId: string, epoch: string, eventId: string | null): Promise<boolean>;
	};
	onSynced?(sessionId: string): Promise<void>;
}

export interface InlineSyncOptions {
	attempts: number;
	deadline: number;
	signal?: AbortSignal;
}

interface SyncContext {
	jobs: SessionMessageJobStore;
	messages: SessionMessageStore;
	gateway: Pick<ProviderGateway, "listMessagePage">;
	leaseMs: number;
	messageMaxBytes: number;
	now: () => Date;
	epochs?: SessionMessageSyncOptions["epochs"];
	onSynced?: SessionMessageSyncOptions["onSynced"];
}

interface PageCursor {
	token: string | null;
	pages: number;
	written: number;
	seen: string[];
	positions: Map<string, number>;
	visited: Set<string>;
	/** 空列表视为定稿。有消息时由最后一条覆盖。 */
	tailSettled: boolean;
}

type MessagePage = { messages: ListedSessionMessage[]; next_page_token: string | null };

function bytesOf(message: ListedSessionMessage) {
	const content = JSON.stringify(message.content);
	const metadata = message.metadata == null ? "" : JSON.stringify(message.metadata);
	const raw = message.source ? JSON.stringify(message.source) : "";
	return Buffer.byteLength(content) + Buffer.byteLength(metadata) + Buffer.byteLength(raw);
}

function plus(now: Date, ms: number) {
	return new Date(now.getTime() + ms).toISOString();
}

function skipCode(target: "missing" | "deleting") {
	return target === "missing" ? "not_kit_session" : "deletion_in_progress";
}

function providerTerminalCode(retryable: boolean) {
	return retryable ? "provider_error" : "provider_rejected";
}

async function finish(
	ctx: SyncContext,
	job: SessionMessageJob,
	status: "succeeded" | "failed" | "skipped",
	errorCode: string | null,
	at = ctx.now().toISOString(),
) {
	await ctx.jobs.finish(job.job_id, job.generation, status, errorCode, at);
}

const runState = new WeakMap<SessionMessageJob, { dirty: boolean; retired: boolean }>();

function stateOf(job: SessionMessageJob) {
	let state = runState.get(job);
	if (!state) {
		state = {
			dirty: job.page_token != null || job.pages_written > 0 || job.resumesPartial === true,
			retired: false,
		};
		runState.set(job, state);
	}
	return state;
}

/** 副本可能已经和已发布末条不一致。仍持有租约时先撤标记，完整同步成功后再重新发布。 */
async function retireMarker(ctx: SyncContext, job: SessionMessageJob) {
	const state = stateOf(job);
	if (!state.dirty || state.retired || !ctx.epochs) return;
	await ctx.jobs.transaction(async () => {
		if (!(await ctx.jobs.owns(job.job_id, job.generation))) return;
		await ctx.epochs?.publish(job.session_id, "", null);
		state.retired = true;
	});
}

/** 首次写入（包括空列表删缺）前撤销旧发布版本。备份恢复后先追上消息库的实际代次。 */
async function prepareWrite(ctx: SyncContext, job: SessionMessageJob) {
	const state = stateOf(job);
	if (state.retired) return ctx.jobs.owns(job.job_id, job.generation);
	const floor = await ctx.messages.currentGeneration(job.session_id);
	return ctx.jobs.transaction(async () => {
		if (!(await ctx.jobs.owns(job.job_id, job.generation))) return false;
		if (floor >= job.generation && !(await ctx.jobs.advanceGeneration(job, floor))) return false;
		if (ctx.epochs && !(await ctx.epochs.publish(job.session_id, "", null))) throw new Error("会话已不存在");
		state.dirty = true;
		state.retired = true;
		return true;
	});
}

/** 本轮已经写过正文，或接手时库里已是半轮。失败退出前撤掉末条标记，避免历史继续读这份副本。 */
async function failTerminal(ctx: SyncContext, job: SessionMessageJob, errorCode: string, at = ctx.now().toISOString()) {
	await retireMarker(ctx, job);
	await finish(ctx, job, "failed", errorCode, at);
}

async function retry(ctx: SyncContext, job: SessionMessageJob, errorCode: string) {
	const attempts = job.attempts + 1;
	const at = ctx.now();
	if (attempts >= MAX_ATTEMPTS) {
		await failTerminal(ctx, job, errorCode, at.toISOString());
		return;
	}
	const delay = BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)] ?? 60_000;
	await ctx.jobs.requeue(job.job_id, job.generation, {
		attempts,
		availableAt: plus(at, delay),
		errorCode,
		now: at.toISOString(),
	});
}

async function readPage(ctx: SyncContext, job: SessionMessageJob, token: string | null): Promise<MessagePage | null> {
	try {
		return await ctx.gateway.listMessagePage(job.session_id, {
			...(token ? { pageToken: token } : {}),
			limit: PAGE_LIMIT,
		});
	} catch (error) {
		const retryable = error instanceof KitError ? error.retryable : true;
		await (retryable ? retry(ctx, job, "provider_error") : failTerminal(ctx, job, providerTerminalCode(retryable)));
		return null;
	}
}

function messageRow(
	message: ListedSessionMessage,
	job: SessionMessageJob,
	target: SessionMessageTarget,
	size: number,
	syncedAt: string,
	position: number,
): SessionMessageRow {
	return {
		sessionId: job.session_id,
		eventId: message.id,
		ordinal: position,
		position,
		object: message.object,
		status: message.status,
		role: message.role,
		type: message.type,
		createdAt: message.created_at,
		isError: message.is_error == null ? null : Number(message.is_error),
		contentJson: JSON.stringify(message.content),
		metadataJson: message.metadata == null ? null : JSON.stringify(message.metadata),
		rawJson: message.source ? JSON.stringify(message.source) : null,
		subjectId: target.subject_id,
		purpose: target.purpose,
		storedBytes: size,
		lastJobId: job.job_id,
		syncedAt,
	};
}

async function collectPage(
	ctx: SyncContext,
	job: SessionMessageJob,
	target: SessionMessageTarget,
	page: MessagePage,
	cursor: PageCursor,
) {
	const batch: SessionMessageRow[] = [];
	const messages = distinguishSyntheticIds(page.messages, cursor.seen.length);
	for (const message of messages) {
		const size = bytesOf(message);
		if (size > ctx.messageMaxBytes) {
			if (batch.length > 0) {
				if (!(await prepareWrite(ctx, job))) return null;
				await ctx.messages.upsert(batch, job.generation);
			}
			await failTerminal(ctx, job, "oversized_message");
			return null;
		}
		const position = cursor.positions.get(message.id) ?? cursor.positions.size;
		cursor.positions.set(message.id, position);
		batch.push(messageRow(message, job, target, size, ctx.now().toISOString(), position));
		cursor.seen.push(message.id);
	}
	return batch;
}

function cursorLoop(cursor: PageCursor, next: string | null) {
	if (cursor.token && cursor.visited.has(cursor.token)) return true;
	if (cursor.token) cursor.visited.add(cursor.token);
	if (next && (next === cursor.token || cursor.visited.has(next))) return true;
	return false;
}

async function writeOnePage(
	ctx: SyncContext,
	job: SessionMessageJob,
	target: SessionMessageTarget,
	cursor: PageCursor,
) {
	if (cursor.pages >= MAX_BACKGROUND_PAGES) {
		await failTerminal(ctx, job, "page_limit");
		return "failed" as const;
	}
	const page = await readPage(ctx, job, cursor.token);
	if (!page) return "failed" as const;
	if (cursorLoop(cursor, page.next_page_token)) {
		await failTerminal(ctx, job, "cursor_repeat");
		return "failed" as const;
	}
	const batch = await collectPage(ctx, job, target, page, cursor);
	if (!batch) return "failed" as const;
	if (batch.length > 0 && !(await prepareWrite(ctx, job))) return "stale" as const;
	if (batch.length > 0) await ctx.messages.upsert(batch, job.generation);
	noteTail(cursor, page);
	cursor.pages += 1;
	cursor.written += batch.reduce((sum, row) => sum + row.storedBytes, 0);
	const at = ctx.now();
	const saved = await ctx.jobs.savePage(job.job_id, job.generation, {
		pageToken: page.next_page_token,
		pagesWritten: cursor.pages,
		storedBytes: cursor.written,
		leaseUntil: plus(at, ctx.leaseMs),
		now: at.toISOString(),
	});
	if (!saved) return "stale" as const;
	cursor.token = page.next_page_token;
	return page.next_page_token ? ("continue" as const) : ("done" as const);
}

function noteTail(cursor: PageCursor, page: MessagePage) {
	const last = page.messages.at(-1);
	if (last) cursor.tailSettled = listedMessageSettled(last);
}

/** ready：完整一轮已删缺，历史可以读。superseded：有更新任务，本轮不发布。stale：租约丢失。 */
type FinishOutcome = "ready" | "superseded" | "stale";

/** 已有更新任务时撤掉末条标记并跳过本轮。返回 null 表示仍由本轮继续。 */
async function yieldToNewer(ctx: SyncContext, job: SessionMessageJob, at: string): Promise<FinishOutcome | null> {
	if (!(await ctx.jobs.owns(job.job_id, job.generation))) return "stale";
	if (!(await ctx.jobs.hasNewerWork(job.session_id, job.job_id))) return null;
	await retireMarker(ctx, job);
	const skipped = await ctx.jobs.finish(job.job_id, job.generation, "skipped", "superseded", at);
	return skipped ? "superseded" : "stale";
}

async function finishJob(
	ctx: SyncContext,
	job: SessionMessageJob,
	seen: readonly string[],
	tailSettled: boolean,
): Promise<FinishOutcome> {
	const at = ctx.now().toISOString();
	const early = await yieldToNewer(ctx, job, at);
	if (early) return early;
	if (!(await prepareWrite(ctx, job))) return "stale";
	await ctx.messages.deleteMissing(job.session_id, seen, job.generation);
	const late = await yieldToNewer(ctx, job, at);
	if (late) return late;
	// 末条未定稿时仍给本次分页一个版本，下一次打开首页继续向云上核对。
	const revision = await ctx.messages.rememberReplica(job.session_id, seen, job.generation);
	const outcome = await ctx.jobs.transaction(async (): Promise<FinishOutcome> => {
		const changed = await yieldToNewer(ctx, job, at);
		if (changed) return changed;
		const ok = await ctx.jobs.finish(job.job_id, job.generation, "succeeded", null, at);
		if (!ok) return "stale";
		const lastId = tailSettled ? (seen.at(-1) ?? "") : null;
		if (ctx.epochs && !(await ctx.epochs.publish(job.session_id, revision, lastId)))
			throw new Error("会话副本发布失败");
		return "ready";
	});
	if (outcome === "ready") {
		try {
			await ctx.onSynced?.(job.session_id);
		} catch {
			// 副本已经发布。名单清理失败留给下一夜再核，不回滚这次同步。
		}
	}
	return outcome;
}

async function release(ctx: SyncContext, job: SessionMessageJob, errorCode: string) {
	const at = ctx.now().toISOString();
	await ctx.jobs.requeue(job.job_id, job.generation, {
		attempts: job.attempts,
		availableAt: at,
		errorCode,
		now: at,
	});
}

function openCursor(): PageCursor {
	return {
		// 每轮必须从头收集有序编号。上次进度只用于识别已有半轮写入。
		token: null,
		pages: 0,
		written: 0,
		seen: [],
		positions: new Map(),
		visited: new Set(),
		tailSettled: true,
	};
}

async function runJob(ctx: SyncContext, job: SessionMessageJob) {
	try {
		const target = await ctx.jobs.target(job.session_id);
		if (target === "missing" || target === "deleting") {
			await retireMarker(ctx, job);
			await finish(ctx, job, "skipped", skipCode(target));
			return;
		}
		const cursor = openCursor();
		let step: "continue" | "done" | "failed" | "stale" = "continue";
		while (step === "continue") step = await writeOnePage(ctx, job, target, cursor);
		if (step === "done") await finishJob(ctx, job, cursor.seen, cursor.tailSettled);
	} catch {
		await retry(ctx, job, "store_error");
	}
}

function wait(ms: number, signal: AbortSignal | undefined, deadline: number) {
	const delay = Math.min(ms, Math.max(0, deadline - Date.now()));
	if (delay === 0) return Promise.resolve();
	return new Promise<void>((resolve, reject) => {
		const timer = setTimeout(resolve, delay);
		signal?.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				reject(
					signal.reason instanceof Error
						? signal.reason
						: new KitError("provider_error", "会话消息尚未同步到本地", { retryable: true }),
				);
			},
			{ once: true },
		);
	});
}

type InlinePage = MessagePage | "retry" | "rejected" | "failed";

async function inlineHalt(ctx: SyncContext, job: SessionMessageJob, options: InlineSyncOptions) {
	if (options.signal?.aborted) {
		await release(ctx, job, "aborted");
		options.signal.throwIfAborted();
	}
	if (Date.now() < options.deadline) return false;
	await release(ctx, job, "history_timeout");
	return true;
}

async function readInlinePage(
	ctx: SyncContext,
	job: SessionMessageJob,
	cursor: PageCursor,
	options: InlineSyncOptions,
	failures: { count: number },
): Promise<InlinePage> {
	try {
		return await ctx.gateway.listMessagePage(job.session_id, {
			...(cursor.token ? { pageToken: cursor.token } : {}),
			limit: PAGE_LIMIT,
		});
	} catch (error) {
		if (options.signal?.aborted) {
			await release(ctx, job, "aborted");
			options.signal.throwIfAborted();
		}
		const retryable = !(error instanceof KitError) || error.retryable !== false;
		failures.count += retryable ? 1 : 0;
		if (!retryable || failures.count >= options.attempts) {
			await failTerminal(ctx, job, providerTerminalCode(retryable));
			return retryable ? "failed" : "rejected";
		}
		return "retry";
	}
}

async function storeInlinePage(
	ctx: SyncContext,
	job: SessionMessageJob,
	target: SessionMessageTarget,
	cursor: PageCursor,
	page: MessagePage,
) {
	if (cursorLoop(cursor, page.next_page_token)) {
		await failTerminal(ctx, job, "cursor_repeat");
		return "rejected" as const;
	}
	const batch = await collectPage(ctx, job, target, page, cursor);
	if (!batch) return "rejected" as const;
	if (batch.length > 0 && !(await prepareWrite(ctx, job))) return "stale" as const;
	if (batch.length > 0) await ctx.messages.upsert(batch, job.generation);
	noteTail(cursor, page);
	cursor.pages += 1;
	cursor.written += batch.reduce((sum, row) => sum + row.storedBytes, 0);
	const at = ctx.now();
	const saved = await ctx.jobs.savePage(job.job_id, job.generation, {
		pageToken: page.next_page_token,
		pagesWritten: cursor.pages,
		storedBytes: cursor.written,
		leaseUntil: plus(at, ctx.leaseMs),
		now: at.toISOString(),
	});
	if (!saved) return "stale" as const;
	cursor.token = page.next_page_token;
	if (page.next_page_token) return "continue" as const;
	const finished = await finishJob(ctx, job, cursor.seen, cursor.tailSettled);
	if (finished === "ready") return "synced" as const;
	if (finished === "superseded") return "superseded" as const;
	return "stale" as const;
}

async function pullInline(
	ctx: SyncContext,
	job: SessionMessageJob,
	target: SessionMessageTarget,
	options: InlineSyncOptions,
) {
	const cursor = openCursor();
	const failures = { count: 0 };
	while (true) {
		if (await inlineHalt(ctx, job, options)) return "timeout" as const;
		const page = await readInlinePage(ctx, job, cursor, options, failures);
		if (page === "retry") continue;
		if (page === "failed" || page === "rejected") return page;
		if (await inlineHalt(ctx, job, options)) return "timeout" as const;
		const step = await storeInlinePage(ctx, job, target, cursor, page);
		if (step === "stale") return "failed" as const;
		if (step !== "continue") return step;
	}
}

async function claimInline(ctx: SyncContext, sessionId: string, options: InlineSyncOptions) {
	if ((await ctx.jobs.inflight(sessionId)) === "running") {
		await wait(200, options.signal, options.deadline);
		return null;
	}
	const at = ctx.now();
	const lease = plus(at, ctx.leaseMs);
	let job = await ctx.jobs.claimSession(sessionId, at.toISOString(), lease);
	if (!job) {
		await ctx.jobs.accept({
			webhookId: `hist_${randomUUID()}`,
			sessionId,
			triggerType: "history.read",
			now: at.toISOString(),
		});
		job = await ctx.jobs.claimSession(sessionId, at.toISOString(), lease);
	}
	if (job) return job;
	await wait(100, options.signal, options.deadline);
	return null;
}

async function runInline(ctx: SyncContext, job: SessionMessageJob, sessionId: string, options: InlineSyncOptions) {
	const target = await ctx.jobs.target(sessionId);
	if (target === "missing" || target === "deleting") {
		await retireMarker(ctx, job);
		await finish(ctx, job, "skipped", skipCode(target));
		throw new KitError("not_found", "会话不存在");
	}
	let outcome: "synced" | "timeout" | "failed" | "rejected" | "superseded";
	try {
		outcome = await pullInline(ctx, job, target, options);
	} catch (error) {
		if (error instanceof KitError) throw error;
		await release(ctx, job, "store_error");
		throw new KitError("provider_error", "会话消息尚未同步到本地", { retryable: true });
	}
	if (outcome === "synced") return "synced" as const;
	if (outcome === "superseded") return "superseded" as const;
	const row = await ctx.jobs.outcome(job.job_id);
	const limited = row?.error_code === "oversized_message";
	throw new KitError("provider_error", limited ? "会话消息超出本地存储上限" : "会话消息尚未同步到本地", {
		retryable: !limited && outcome !== "rejected",
	});
}

export function createSessionMessageSync(options: SessionMessageSyncOptions) {
	const ctx: SyncContext = {
		jobs: options.jobs,
		messages: options.messages,
		gateway: options.gateway,
		leaseMs: options.leaseMs ?? 2 * 60 * 1000,
		messageMaxBytes: options.messageMaxBytes ?? MESSAGE_MAX_BYTES,
		now: () => options.now?.() ?? new Date(),
		...(options.epochs ? { epochs: options.epochs } : {}),
		...(options.onSynced ? { onSynced: options.onSynced } : {}),
	};

	return {
		accept(input: { webhookId: string; sessionId: string; triggerType: string }) {
			return ctx.jobs.accept({ ...input, now: ctx.now().toISOString() });
		},
		recover() {
			return ctx.jobs.recover(ctx.now().toISOString());
		},
		async runOnce() {
			if (!ctx.messages.configured) return false;
			const at = ctx.now();
			const job = await ctx.jobs.claim(at.toISOString(), plus(at, ctx.leaseMs));
			if (!job) return false;
			await runJob(ctx, job);
			return true;
		},
		/**
		 * 历史请求内补同步。立即重试可重试错误，不使用后台的长退避。
		 * 本轮发现更新任务就改拉那一轮；没做删缺或丢掉租约时不返回，避免历史读到混有旧事件的副本。
		 */
		async syncInline(sessionId: string, options: InlineSyncOptions) {
			if (!ctx.messages.configured) throw new KitError("internal", MESSAGE_STORE_UNCONFIGURED);
			while (Date.now() < options.deadline) {
				options.signal?.throwIfAborted();
				const job = await claimInline(ctx, sessionId, options);
				if (!job) continue;
				const outcome = await runInline(ctx, job, sessionId, options);
				if (outcome === "superseded") continue;
				return;
			}
			throw new KitError("provider_error", "会话消息尚未同步到本地", { retryable: true });
		},
	};
}

export type SessionMessageSync = ReturnType<typeof createSessionMessageSync>;
