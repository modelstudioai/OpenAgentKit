import type { KitServices } from "../app-env.ts";
import type { ServerConfig } from "../config.ts";
import { createMockGateway, type MockTelemetrySource } from "../gateway/mock.ts";
import { createSdkGateway } from "../gateway/sdk.ts";
import { listedMessageSettled } from "../gateway/session-messages.ts";
import type { ProviderGateway } from "../gateway/types.ts";
import { SessionMessageScheduler } from "../schedulers/session-message-scheduler/index.ts";
import { createAuditLog } from "../store/audit.ts";
import { createBrandingStore } from "../store/branding.ts";
import { createCatalogStore } from "../store/catalog.ts";
import { connectDatabase, type DatabaseConnection, prepareDatabase } from "../store/connect.ts";
import { createFileStore } from "../store/files.ts";
import { createGroupStore } from "../store/groups.ts";
import { createMemberSessionStore } from "../store/member-sessions.ts";
import { createMemberStore } from "../store/members.ts";
import { createMongoMessageCollection } from "../store/mongodb-messages.ts";
import { createOidcAuthStore } from "../store/oidc-auth.ts";
import { createOperationStore } from "../store/operations.ts";
import { createPresetPackStore } from "../store/preset-packs.ts";
import { createQuotaStore } from "../store/quota.ts";
import { createResourceDraftStore } from "../store/resource-drafts.ts";
import { createSessionDeletionStore } from "../store/session-deletions.ts";
import { createDocumentSessionMessageStore } from "../store/session-message-documents.ts";
import { createSessionMessageJobStore } from "../store/session-message-jobs.ts";
import { createUnavailableSessionMessageStore, type SessionMessageStore } from "../store/session-messages.ts";
import { createSessionUsageStore } from "../store/session-usage.ts";
import { createSessionIndex } from "../store/sessions.ts";
import { createTemplateStore } from "../store/templates.ts";
import { createUsageLimitStore } from "../store/usage-limits.ts";
import { createConfirmGate } from "./confirm-gate.ts";
import { createDebugService } from "./debug.ts";
import { createEvalService } from "./eval.ts";
import { createEventBufferRegistry } from "./event-buffer.ts";
import { createFileService } from "./files.ts";
import { createGroupService } from "./groups.ts";
import { createMemberAuthService } from "./member-auth.ts";
import { createMemberUsageService } from "./member-usage.ts";
import { createMemberService } from "./members.ts";
import { createMetrics } from "./metrics.ts";
import { createOidcAuthService } from "./oidc-auth.ts";
import { createOperationRunner } from "./operations.ts";
import { createPresetPackService } from "./preset-packs.ts";
import { createQuotaService } from "./quota.ts";
import { createRateLimiter } from "./rate-limit.ts";
import { createResourceDraftService } from "./resource-drafts.ts";
import { createSessionHistory, HISTORY_SYNC_ATTEMPTS } from "./session-history.ts";
import { createSessionMessageSync } from "./session-message-sync.ts";
import { createSessionService } from "./sessions.ts";
import { createTemplateService } from "./templates.ts";
import { createUsageLimitService } from "./usage-limits.ts";

export function createGateway(config: ServerConfig, telemetry?: MockTelemetrySource): ProviderGateway {
	if (config.resolvedGateway === "sdk" && config.bailian) return createSdkGateway(config.bailian);
	return createMockGateway({ fileScanDelayMs: config.mockFileScanDelayMs, telemetry });
}

export async function openKitServices(config: ServerConfig) {
	const database = await connectDatabase(config);
	try {
		return createKitServices(config, database);
	} catch (error) {
		await database.close().catch(() => undefined);
		throw error;
	}
}

export interface KitServiceOptions {
	/** 测试注入内存消息存储。生产路径按配置选择 MongoDB 或未配置存储。 */
	messages?: SessionMessageStore;
}

function openMessageStore(config: ServerConfig, override?: SessionMessageStore) {
	if (override) return { store: override, close: async () => {} };
	if (!config.mongodb) return { store: createUnavailableSessionMessageStore(), close: async () => {} };
	const collection = createMongoMessageCollection(config.mongodb.url);
	return { store: createDocumentSessionMessageStore(collection), close: () => collection.close() };
}

export function createKitServices(
	config: ServerConfig,
	connection: DatabaseConnection,
	options: KitServiceOptions = {},
): KitServices & {
	close(): Promise<void>;
} {
	if (!config.oidc) throw new Error("缺少 Keycloak OIDC 配置");
	const database = prepareDatabase(connection, config.quotaDefaultMonthly);
	const branding = createBrandingStore(database);
	const usageSnapshots = createSessionUsageStore(database);
	// mock 网关不读本地库（保持 Provider 抽象分层），账本聚合经注入成为其演示明细的数据源。
	const gateway = createGateway(config, {
		byAgent: () => usageSnapshots.telemetryByAgent(),
		bySession: (sessionId) => usageSnapshots.telemetryBySession(sessionId),
		byAgentHour: () => usageSnapshots.telemetryByAgentHour(),
	});
	const buffers = createEventBufferRegistry();
	const sessionIndex = createSessionIndex(database);
	const catalog = createCatalogStore(database);
	const operations = createOperationStore(database);
	const audit = createAuditLog(database);
	const memberStore = createMemberStore(database);
	const oidcAuth = createOidcAuthService({
		config: config.oidc,
		store: createOidcAuthStore(database),
		members: memberStore,
		audit,
	});
	const members = createMemberService({ store: memberStore, audit, oidcAuth });
	const memberUsage = createMemberUsageService({
		store: usageSnapshots,
		members: memberStore,
		gateway,
		sessionIndex,
	});
	const memberAuth = createMemberAuthService({
		members: memberStore,
		sessions: createMemberSessionStore(database),
		audit,
	});
	const gate = createConfirmGate(config);
	const groups = createGroupService({ store: createGroupStore(database), audit, gate });
	const templates = createTemplateService({
		store: createTemplateStore(database),
		gateway,
		audit,
		catalog,
		gate,
	});
	const runner = createOperationRunner(operations);
	const limiter = createRateLimiter({ rps: config.rateLimitRps, burst: config.rateLimitBurst });
	const metrics = createMetrics();
	const openedMessages = openMessageStore(config, options.messages);
	const messageStore = openedMessages.store;
	const files = createFileService({ gateway, sessionIndex, store: createFileStore(database), metrics });
	const usageLimits = createUsageLimitService({
		buffers,
		store: createUsageLimitStore(database),
		members: memberStore,
		sessionIndex,
		snapshots: usageSnapshots,
		gateway,
		audit,
	});
	const messageJobs = createSessionMessageJobStore(database);
	const sessionMessageSync = createSessionMessageSync({
		jobs: messageJobs,
		messages: messageStore,
		gateway,
		epochs: {
			snapshot: (sessionId) => sessionIndex.replica(sessionId),
			publish: (sessionId, epoch, eventId) => sessionIndex.publishMessageEpoch(sessionId, epoch, eventId),
		},
	});
	const sessionHistory = createSessionHistory({
		attempts: HISTORY_SYNC_ATTEMPTS,
		jobs: messageJobs,
		messages: messageStore,
		sync: sessionMessageSync,
		replica: (sessionId) => sessionIndex.replica(sessionId),
		tail: async (sessionId, signal) => {
			const message = await gateway.listMessageTail(sessionId, signal ? { signal } : {});
			return message ? { id: message.id, settled: listedMessageSettled(message) } : null;
		},
	});
	const scheduler = new SessionMessageScheduler({
		intervalMs: 2_000,
		recover: () => sessionMessageSync.recover(),
		runOnce: () => sessionMessageSync.runOnce(),
	});
	const sessions = createSessionService({
		usageLimits,
		memberUsage,
		deletionStore: createSessionDeletionStore(database),
		gateway,
		buffers,
		sessionIndex,
		pingIntervalMs: config.pingIntervalMs,
		fileScanTimeoutMs: config.fileScanTimeoutMs,
		metrics,
		messages: messageStore,
		...(config.sessionMessageSyncMode === "stream" && messageStore.configured
			? {
					enqueueStream: async (input: { webhookId: string; sessionId: string; triggerType: string }) => {
						await sessionMessageSync.accept(input);
						scheduler.wake();
					},
				}
			: {}),
	});
	const evalService = createEvalService(config.evalWorkspaces);
	const quota = createQuotaService({
		store: createQuotaStore(database),
		catalog,
		sessionIndex,
		audit,
	});
	const resourceDrafts = createResourceDraftService({
		config,
		gateway,
		store: createResourceDraftStore(database),
		gate,
		runner,
		audit,
		operations,
	});
	const debug = createDebugService({
		sessions,
		sessionIndex,
		files,
		gateway,
		gate,
		audit,
	});
	return {
		config,
		close: async () => {
			await scheduler.stop();
			await openedMessages.close();
			await database.close();
		},
		branding,
		gateway,
		buffers,
		catalog,
		sessionIndex,
		operations,
		audit,
		gate,
		runner,
		sessions,
		sessionMessageSync,
		sessionHistory,
		scheduler,
		quota,
		usageLimits,
		members,
		groups,
		templates,
		presetPacks: createPresetPackService({ store: createPresetPackStore(database), gateway }),
		memberUsage,
		memberAuth,
		oidcAuth,
		files,
		eval: evalService,
		resourceDrafts,
		debug,
		limiter,
		metrics,
	};
}
