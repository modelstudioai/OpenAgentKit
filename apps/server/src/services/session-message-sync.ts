import { randomUUID } from "node:crypto";
import { KitError } from "@openagentkit/sdk/protocol";
import type { ListedSessionMessage } from "../gateway/session-messages.ts";
import type { ProviderGateway } from "../gateway/types.ts";
import type { SessionMessageJob, SessionMessageJobStore, SessionMessageTarget } from "../store/session-message-jobs.ts";
import type { SessionMessageRow, SessionMessageStore } from "../store/session-messages.ts";
import type { SessionReplica } from "../store/sessions.ts";

const PAGE_LIMIT = 100;
const MAX_ATTEMPTS = 4;
const BACKOFF_MS = [10_000, 30_000, 60_000];
const MESSAGE_MAX_BYTES = 256 * 1024;
const SESSION_MAX_BYTES = 8 * 1024 * 1024;

export interface SessionMessageSyncOptions {
	jobs: SessionMessageJobStore;
	messages: SessionMessageStore;
	gateway: Pick<ProviderGateway, "listMessagePage">;
	leaseMs?: number;
	messageMaxBytes?: number;
	sessionMaxBytes?: number;
	now?: () => Date;
	epochs?: {
		snapshot(sessionId: string): Promise<SessionReplica | null>;
		publish(sessionId: string, epoch: string, eventId: string | null): Promise<boolean>;
	};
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
	sessionMaxBytes: number;
	now: () => Date;
	epochs?: SessionMessageSyncOptions["epochs"];
}

interface PageCursor {
	token: string | null;
	pages: number;
	written: number;
	seen: string[];
	known: Map<string, number>;
	existing: number;
	nextOrdinal: number;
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

function limitCode(messageBytes: number, messageMaxBytes: number) {
	return messageBytes > messageMaxBytes ? "oversized_message" : "oversized_session";
}

async function retry(ctx: SyncContext, job: SessionMessageJob, errorCode: string) {
	const attempts = job.attempts + 1;
	const at = ctx.now();
	if (attempts >= MAX_ATTEMPTS) {
		await ctx.jobs.finish(job.job_id, "failed", errorCode, at.toISOString());
		return;
	}
	const delay = BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)] ?? 60_000;
	await ctx.jobs.requeue(job.job_id, {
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
		await (retryable
			? retry(ctx, job, "provider_error")
			: ctx.jobs.finish(job.job_id, "failed", "provider_error", ctx.now().toISOString()));
		return null;
	}
}

function messageRow(
	message: ListedSessionMessage,
	job: SessionMessageJob,
	target: SessionMessageTarget,
	size: number,
	syncedAt: string,
	ordinal: number,
): SessionMessageRow {
	return {
		sessionId: job.session_id,
		eventId: message.id,
		ordinal,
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
	for (const message of page.messages) {
		const size = bytesOf(message);
		const previous = cursor.known.get(message.id) ?? 0;
		if (size > ctx.messageMaxBytes || cursor.existing - previous + size > ctx.sessionMaxBytes) {
			if (batch.length > 0) await ctx.messages.upsert(batch);
			await ctx.jobs.finish(job.job_id, "failed", limitCode(size, ctx.messageMaxBytes), ctx.now().toISOString());
			return null;
		}
		batch.push(messageRow(message, job, target, size, ctx.now().toISOString(), cursor.nextOrdinal));
		cursor.nextOrdinal += 1;
		cursor.existing = cursor.existing - previous + size;
		cursor.known.set(message.id, size);
		cursor.seen.push(message.id);
	}
	return batch;
}

async function writeOnePage(
	ctx: SyncContext,
	job: SessionMessageJob,
	target: SessionMessageTarget,
	cursor: PageCursor,
) {
	const page = await readPage(ctx, job, cursor.token);
	if (!page) return "failed" as const;
	if (cursor.token && page.next_page_token === cursor.token) {
		await ctx.jobs.finish(job.job_id, "failed", "cursor_repeat", ctx.now().toISOString());
		return "failed" as const;
	}
	const batch = await collectPage(ctx, job, target, page, cursor);
	if (!batch) return "failed" as const;
	if (batch.length > 0) await ctx.messages.upsert(batch);
	cursor.pages += 1;
	cursor.written += batch.reduce((sum, row) => sum + row.storedBytes, 0);
	const at = ctx.now();
	await ctx.jobs.savePage(job.job_id, {
		pageToken: page.next_page_token,
		pagesWritten: cursor.pages,
		storedBytes: cursor.written,
		leaseUntil: plus(at, ctx.leaseMs),
		now: at.toISOString(),
	});
	cursor.token = page.next_page_token;
	return page.next_page_token ? ("continue" as const) : ("done" as const);
}

async function finishJob(ctx: SyncContext, job: SessionMessageJob, seen: readonly string[], epoch?: string) {
	const at = ctx.now().toISOString();
	if (await ctx.jobs.hasNewerWork(job.session_id, job.job_id)) {
		await ctx.jobs.finish(job.job_id, "skipped", "superseded", at);
		return;
	}
	const fullPass = job.page_token == null;
	if (fullPass) await ctx.messages.deleteMissing(job.session_id, seen);
	await ctx.jobs.finish(job.job_id, "succeeded", null, at);
	if (fullPass && epoch) await ctx.epochs?.publish(job.session_id, epoch, seen.at(-1) ?? null);
}

async function claimEpoch(ctx: SyncContext, job: SessionMessageJob) {
	if (job.page_token != null || !ctx.epochs) return undefined;
	const snap = await ctx.epochs.snapshot(job.session_id);
	if (!snap?.lastEventAt || !snap.status || snap.status === "running" || snap.idleEpoch !== snap.lastEventAt)
		return undefined;
	return snap.lastEventAt;
}

async function release(ctx: SyncContext, job: SessionMessageJob, errorCode: string) {
	const at = ctx.now().toISOString();
	await ctx.jobs.requeue(job.job_id, { attempts: job.attempts, availableAt: at, errorCode, now: at });
}

async function openCursor(ctx: SyncContext, job: SessionMessageJob): Promise<PageCursor> {
	const known = await ctx.messages.sizes(job.session_id);
	return {
		token: job.page_token,
		pages: job.pages_written,
		written: job.stored_bytes,
		seen: [],
		known,
		existing: [...known.values()].reduce((sum, size) => sum + size, 0),
		nextOrdinal: job.page_token == null ? 0 : await ctx.messages.nextOrdinal(job.session_id),
	};
}

async function runJob(ctx: SyncContext, job: SessionMessageJob) {
	const target = await ctx.jobs.target(job.session_id);
	if (target === "missing" || target === "deleting") {
		await ctx.jobs.finish(job.job_id, "skipped", skipCode(target), ctx.now().toISOString());
		return;
	}
	const cursor = await openCursor(ctx, job);
	const epoch = await claimEpoch(ctx, job);
	let step: "continue" | "done" | "failed" = "continue";
	while (step === "continue") step = await writeOnePage(ctx, job, target, cursor);
	if (step === "done") await finishJob(ctx, job, cursor.seen, epoch);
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
			await ctx.jobs.finish(job.job_id, "failed", "provider_error", ctx.now().toISOString());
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
	epoch: string | undefined,
) {
	if (cursor.token && page.next_page_token === cursor.token) {
		await ctx.jobs.finish(job.job_id, "failed", "cursor_repeat", ctx.now().toISOString());
		return "rejected" as const;
	}
	const batch = await collectPage(ctx, job, target, page, cursor);
	if (!batch) return "rejected" as const;
	if (batch.length > 0) await ctx.messages.upsert(batch);
	cursor.pages += 1;
	cursor.written += batch.reduce((sum, row) => sum + row.storedBytes, 0);
	const at = ctx.now();
	await ctx.jobs.savePage(job.job_id, {
		pageToken: page.next_page_token,
		pagesWritten: cursor.pages,
		storedBytes: cursor.written,
		leaseUntil: plus(at, ctx.leaseMs),
		now: at.toISOString(),
	});
	cursor.token = page.next_page_token;
	if (page.next_page_token) return "continue" as const;
	await finishJob(ctx, job, cursor.seen, epoch);
	return "synced" as const;
}

async function pullInline(
	ctx: SyncContext,
	job: SessionMessageJob,
	target: SessionMessageTarget,
	options: InlineSyncOptions,
) {
	const cursor = await openCursor(ctx, job);
	const epoch = await claimEpoch(ctx, job);
	const failures = { count: 0 };
	while (true) {
		if (await inlineHalt(ctx, job, options)) return "timeout" as const;
		const page = await readInlinePage(ctx, job, cursor, options, failures);
		if (page === "retry") continue;
		if (page === "failed" || page === "rejected") return page;
		const step = await storeInlinePage(ctx, job, target, cursor, page, epoch);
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
		await ctx.jobs.finish(job.job_id, "skipped", skipCode(target), ctx.now().toISOString());
		throw new KitError("not_found", "会话不存在");
	}
	const outcome = await pullInline(ctx, job, target, options);
	if (outcome === "synced") return;
	const row = await ctx.jobs.outcome(job.job_id);
	const limited = row?.error_code === "oversized_message" || row?.error_code === "oversized_session";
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
		sessionMaxBytes: options.sessionMaxBytes ?? SESSION_MAX_BYTES,
		now: () => options.now?.() ?? new Date(),
		...(options.epochs ? { epochs: options.epochs } : {}),
	};

	return {
		accept(input: { webhookId: string; sessionId: string; triggerType: string }) {
			return ctx.jobs.accept({ ...input, now: ctx.now().toISOString() });
		},
		recover() {
			return ctx.jobs.recover(ctx.now().toISOString());
		},
		async runOnce() {
			const at = ctx.now();
			const job = await ctx.jobs.claim(at.toISOString(), plus(at, ctx.leaseMs));
			if (!job) return false;
			await runJob(ctx, job);
			return true;
		},
		/** 历史请求内补同步。立即重试可重试错误，不使用后台的长退避。 */
		async syncInline(sessionId: string, options: InlineSyncOptions) {
			while (Date.now() < options.deadline) {
				options.signal?.throwIfAborted();
				const job = await claimInline(ctx, sessionId, options);
				if (!job) continue;
				await runInline(ctx, job, sessionId, options);
				return;
			}
			throw new KitError("provider_error", "会话消息尚未同步到本地", { retryable: true });
		},
	};
}

export type SessionMessageSync = ReturnType<typeof createSessionMessageSync>;
