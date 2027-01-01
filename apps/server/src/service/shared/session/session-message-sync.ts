import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit, Optional } from "@nestjs/common";
import type { ServerConfig } from "../../../config.ts";
import { listedMessageSettled } from "../../../gateway/session-messages.ts";
import type { ProviderGateway } from "../../../gateway/types.ts";
import { SessionMessageScheduler } from "../../../schedulers/session-message-scheduler/index.ts";
import { SessionReconcileScheduler } from "../../../schedulers/session-reconcile-scheduler/index.ts";
import { StoreDatabase } from "../../../store/database.ts";
import { createMongoMessageCollection } from "../../../store/mongodb-messages.ts";
import { createDocumentSessionMessageStore } from "../../../store/session-message-documents.ts";
import { createSessionMessageJobStore } from "../../../store/session-message-jobs.ts";
import { createUnavailableSessionMessageStore, type SessionMessageStore } from "../../../store/session-messages.ts";
import { KIT_CONFIG, KIT_PROVIDER_GATEWAY } from "../../../utils/injection-tokens.ts";
import { createSessionHistory, HISTORY_SYNC_ATTEMPTS, type SessionHistory } from "../../../utils/session-history.ts";
import { createSessionMessageSync, type SessionMessageSync } from "../../../utils/session-message-sync.ts";
import { SessionIndexService } from "./session-index.ts";
import { SessionReconcileService } from "./session-reconcile.ts";

/**
 * 终态消息入队、调度写入 MongoDB。已配置时浏览器历史读本地副本；未配置时直接读 Provider。
 * 方案 A（stream）由 SessionService 在 SSE 终态后调用 enqueueStream；方案 B 走 webhook accept。
 * 已配置 MongoDB 且会话消息正文补同步定时任务开关打开时，同时启动该定时器。
 */
@Injectable()
export class SessionMessageSyncService implements OnModuleInit, OnModuleDestroy {
	readonly messages: SessionMessageStore;
	readonly sync: SessionMessageSync;
	readonly history: SessionHistory;
	readonly scheduler: SessionMessageScheduler;
	readonly reconcile: SessionReconcileService;
	readonly reconcileScheduler: SessionReconcileScheduler;
	private readonly closeMessages: () => Promise<void>;

	constructor(
		@Inject(StoreDatabase) db: StoreDatabase,
		@Inject(KIT_CONFIG) readonly config: ServerConfig,
		@Inject(KIT_PROVIDER_GATEWAY) gateway: ProviderGateway,
		@Inject(SessionIndexService) sessionIndex: SessionIndexService,
		@Optional() @Inject("KIT_SESSION_MESSAGE_STORE_OVERRIDE") override?: SessionMessageStore,
	) {
		const opened = openMessageStore(config, override);
		this.messages = opened.store;
		this.closeMessages = opened.close;
		const jobs = createSessionMessageJobStore(db);
		this.scheduler = new SessionMessageScheduler({
			intervalMs: 2_000,
			recover: () => this.sync.recover(),
			runOnce: () => this.sync.runOnce(),
		});
		this.reconcile = new SessionReconcileService({
			db,
			jobs,
			messages: this.messages,
			gateway,
			config: config.sessionReconcile,
			wake: () => this.scheduler.wake(),
		});
		this.reconcileScheduler = new SessionReconcileScheduler({
			config: config.sessionReconcile,
			reconcile: this.reconcile,
		});
		this.sync = createSessionMessageSync({
			jobs,
			messages: this.messages,
			gateway,
			epochs: {
				publish: (sessionId, epoch, eventId) => sessionIndex.publishMessageEpoch(sessionId, epoch, eventId),
			},
			onSynced: (sessionId) => this.reconcile.releasePending(sessionId),
		});
		this.history = createSessionHistory({
			attempts: HISTORY_SYNC_ATTEMPTS,
			jobs,
			messages: this.messages,
			sync: this.sync,
			replica: (sessionId) => sessionIndex.replica(sessionId),
			tail: async (sessionId, signal) => {
				const message = await gateway.listMessageTail(sessionId, signal ? { signal } : {});
				return message ? { id: message.id, settled: listedMessageSettled(message) } : null;
			},
			providerEvents: (sessionId, query) => gateway.listEvents(sessionId, query),
		});
	}

	async onModuleInit() {
		if (this.messages.configured) await this.scheduler.start();
		if (this.messages.configured && this.config.sessionReconcile.enabled) await this.reconcileScheduler.start();
	}

	async onModuleDestroy() {
		await this.reconcileScheduler.stop();
		await this.scheduler.stop();
		await this.closeMessages();
	}

	accept(input: { webhookId: string; sessionId: string; triggerType: string }) {
		return this.sync.accept(input);
	}

	wake() {
		this.scheduler.wake();
	}

	/** 启用副本后，首次 DELETE 前应收齐正文。失败时由删除流程保留远端会话。 */
	async flush(sessionId: string, deadline: number) {
		if (!this.messages.configured) return;
		await this.sync.syncInline(sessionId, {
			attempts: HISTORY_SYNC_ATTEMPTS,
			deadline,
		});
	}

	/** stream 模式：封存代号后入队。失败只记日志。webhook 模式返回 no-op。 */
	enqueueStream():
		| ((input: { webhookId: string; sessionId: string; triggerType: string }) => Promise<void>)
		| undefined {
		if (this.config.sessionMessageSyncMode !== "stream" || !this.messages.configured) return undefined;
		return async (input) => {
			await this.sync.accept(input);
			this.scheduler.wake();
		};
	}

	events(
		sessionId: string,
		options: { afterId?: string; pageToken?: string; limit?: number; signal?: AbortSignal } = {},
	) {
		return this.history.events(sessionId, options);
	}
}

function openMessageStore(config: ServerConfig, override?: SessionMessageStore) {
	if (override) return { store: override, close: async () => {} };
	if (!config.mongodb) return { store: createUnavailableSessionMessageStore(), close: async () => {} };
	const collection = createMongoMessageCollection(config.mongodb.url);
	return { store: createDocumentSessionMessageStore(collection), close: () => collection.close() };
}
