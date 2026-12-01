import type { KitServices } from "../app-env.ts";
import type { ServerConfig } from "../config.ts";
import { createAgentsChatGateway } from "../gateway/agents-chat.ts";
import { createMockGateway, type MockTelemetrySource } from "../gateway/mock.ts";
import { createSdkGateway } from "../gateway/sdk.ts";
import { createSessionApiGateway } from "../gateway/session-api.ts";
import type { ProviderGateway } from "../gateway/types.ts";
import { createAgentsToolResultStore } from "../store/agents-tool-results.ts";
import { createAuditLog } from "../store/audit.ts";
import { createBrandingStore } from "../store/branding.ts";
import { createCatalogStore } from "../store/catalog.ts";
import { connectDatabase, type DatabaseConnection, prepareDatabase } from "../store/connect.ts";
import { createFileStore } from "../store/files.ts";
import { createGroupStore } from "../store/groups.ts";
import { createMemberSessionStore } from "../store/member-sessions.ts";
import { createMemberStore } from "../store/members.ts";
import { createOidcAuthStore } from "../store/oidc-auth.ts";
import { createOperationStore } from "../store/operations.ts";
import { createPresetPackStore } from "../store/preset-packs.ts";
import { createQuotaStore } from "../store/quota.ts";
import { createResourceDraftStore } from "../store/resource-drafts.ts";
import { createSessionDeletionStore } from "../store/session-deletions.ts";
import { createSessionUsageStore } from "../store/session-usage.ts";
import { createSessionIndex } from "../store/sessions.ts";
import { createTemplateStore } from "../store/templates.ts";
import { createUsageLimitStore } from "../store/usage-limits.ts";
import { createAgentsLocalFileTool } from "./agents-local-file-tool.ts";
import { createConfirmGate } from "./confirm-gate.ts";
import { createDebugService } from "./debug.ts";
import { createEvalService } from "./eval.ts";
import { createEventBufferRegistry } from "./event-buffer.ts";
import { createFileService } from "./files.ts";
import { createGroupService } from "./groups.ts";
import { createLocalJobsService } from "./local-jobs.ts";
import { createLocalWorkspaces } from "./local-workspaces.ts";
import { createMaBashGateway, createMaLocalFileRuntime } from "./ma-local-file-runtime.ts";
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
import { createSessionMutations } from "./session-mutations.ts";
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

export function createKitServices(
	config: ServerConfig,
	connection: DatabaseConnection,
): KitServices & {
	close(): Promise<void>;
} {
	if (config.authMode === "oidc" && !config.oidc) throw new Error("缺少 Keycloak OIDC 配置");
	const database = prepareDatabase(connection, config.quotaDefaultMonthly);
	const branding = createBrandingStore(database);
	const usageSnapshots = createSessionUsageStore(database);
	// mock 网关不读本地库（保持 Provider 抽象分层），账本聚合经注入成为其演示明细的数据源。
	const legacy = createGateway(config, {
		byAgent: () => usageSnapshots.telemetryByAgent(),
		bySession: (sessionId) => usageSnapshots.telemetryBySession(sessionId),
	});
	const buffers = createEventBufferRegistry();
	const sessionIndex = createSessionIndex(database);
	const usageLimitStore = createUsageLimitStore(database);
	const deletionStore = createSessionDeletionStore(database);
	const mutations = createSessionMutations(async (id) => !!(await deletionStore.get(id)));
	const memberStore = createMemberStore(database);
	const memberActive = async (id: string) => (await memberStore.findById(id))?.status === "active";
	const localWorkspaces = createLocalWorkspaces(config, sessionIndex, memberActive, stopWorkspaceBash);
	const toolDeps = { localWorkspaces, results: createAgentsToolResultStore(database), mutations, memberActive };
	const agentsConfig = config.agentsChat;
	const agents =
		agentsConfig?.credentials &&
		createAgentsChatGateway({ ...agentsConfig.credentials, streamTimeoutMs: config.pingTimeoutMs });
	const fileTool =
		agents &&
		agentsConfig &&
		createAgentsLocalFileTool({
			...toolDeps,
			roots: agentsConfig.fileRoots,
			gateway: agents,
		});
	const maBashGateway = legacy.maLocalActions && createMaBashGateway(legacy, sessionIndex, memberActive);
	const maTool =
		maBashGateway &&
		createAgentsLocalFileTool({
			...toolDeps,
			api: "ma",
			roots: config.maChatFileRoots ?? new Map(),
			gateway: maBashGateway,
		});
	async function stopWorkspaceBash(sessionId: string) {
		await Promise.all([fileTool?.stopWorkspaceBash(sessionId), maTool?.stopWorkspaceBash(sessionId)]);
	}
	const gateway = createSessionApiGateway({
		legacy,
		agents,
		index: sessionIndex,
		requests: usageLimitStore.agents,
		starts: usageLimitStore.starts,
		maLocalTools:
			maTool && maBashGateway
				? createMaLocalFileRuntime({
						legacy,
						index: sessionIndex,
						...toolDeps,
						resolveTools: maTool.forMember,
						async validateBash(sessionId, memberId, slug, signal) {
							const snapshot = await maBashGateway.readRequiredActions(sessionId, signal);
							await maTool.validateBash({ sessionId, memberId, slug }, snapshot, signal);
						},
					})
				: undefined,
		fileTool,
	});
	const catalog = createCatalogStore(database);
	const operations = createOperationStore(database);
	const audit = createAuditLog(database);
	const oidcAuth = config.oidc
		? createOidcAuthService({ config: config.oidc, store: createOidcAuthStore(database), members: memberStore, audit })
		: undefined;
	const members = createMemberService({ store: memberStore, audit, passwordLogin: config.passwordLogin, oidcAuth });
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
	const files = createFileService({ gateway, sessionIndex, store: createFileStore(database), metrics });
	const quota = createQuotaService({ store: createQuotaStore(database), catalog, sessionIndex, audit });
	const usageLimits = createUsageLimitService({
		localWorkspaces,
		buffers,
		store: usageLimitStore,
		members: memberStore,
		sessionIndex,
		snapshots: usageSnapshots,
		gateway,
		audit,
		quota,
	});
	const sessions = createSessionService({
		agentsBash: fileTool,
		localWorkspaces,
		maBash: maTool,
		maToolsForMember: maTool?.forMember,
		usageLimits,
		memberUsage,
		deletionStore,
		mutations,
		gateway,
		buffers,
		sessionIndex,
		pingIntervalMs: config.pingIntervalMs,
		fileScanTimeoutMs: config.fileScanTimeoutMs,
		metrics,
	});
	const evalService = createEvalService(config.evalWorkspaces);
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
		async close() {
			try {
				await Promise.all([fileTool?.closeBash(), maTool?.closeBash()]);
			} finally {
				await database.close();
			}
		},
		localJobs: createLocalJobsService(sessionIndex, (owner, api) =>
			(api === "ma" ? maTool : fileTool)?.inspectJobs(owner),
		),
		localWorkspaces,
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
