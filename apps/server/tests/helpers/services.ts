import type { KitRuntimeServices } from "../../src/app-env.ts";
import type { ServerConfig } from "../../src/config.ts";
import type { openDevices } from "../../src/module/device-runtime.ts";
import { createProviderRuntime } from "../../src/module/gateways.ts";
import { createInfrastructure } from "../../src/module/infrastructure.ts";
import { AdminAgentAccessService } from "../../src/service/admin/catalog/agent-access.ts";
import { AdminCatalogService } from "../../src/service/admin/catalog/catalog.ts";
import { PresetPackService } from "../../src/service/admin/catalog/preset-packs.ts";
import { TemplateDeletionService } from "../../src/service/admin/catalog/template-deletion.ts";
import { TemplateListingService } from "../../src/service/admin/catalog/template-listing.ts";
import { TemplateService } from "../../src/service/admin/catalog/templates.ts";
import { DebugService } from "../../src/service/admin/debug.ts";
import { EvalService } from "../../src/service/admin/eval.ts";
import { LegacyAdminOwnershipService } from "../../src/service/admin/legacy-admin-ownership.ts";
import { GroupService } from "../../src/service/admin/member/groups.ts";
import { MemberService } from "../../src/service/admin/member/members.ts";
import { ProviderAdminService } from "../../src/service/admin/provider-admin.ts";
import { ResourceDraftService } from "../../src/service/admin/resource-draft/resource-drafts.ts";
import { TemplateUsageService } from "../../src/service/admin/template-usage.ts";
import { AdminSessionService } from "../../src/service/shared/admin-session.ts";
import { AgentAccessService } from "../../src/service/shared/agent-access.ts";
import { AuditService } from "../../src/service/shared/audit.ts";
import { AuthSourceRegistry } from "../../src/service/shared/auth-sources.ts";
import { BrandingService } from "../../src/service/shared/branding.ts";
import { CatalogService } from "../../src/service/shared/catalog.ts";
import { CatalogResourceService } from "../../src/service/shared/catalog-resources.ts";
import { ConfidentialOidcService } from "../../src/service/shared/confidential-oidc.ts";
import { ConfirmGate } from "../../src/service/shared/confirm-gate.ts";
import { MemberAuthService } from "../../src/service/shared/member-auth.ts";
import { MemberDirectoryService } from "../../src/service/shared/member-directory.ts";
import { MemberUsageService } from "../../src/service/shared/member-usage.ts";
import { OidcAdminAuthorizationService } from "../../src/service/shared/oidc-admin-authorization.ts";
import { OidcAuthService } from "../../src/service/shared/oidc-auth.ts";
import { OperationService } from "../../src/service/shared/operations.ts";
import { ProviderSettingsService } from "../../src/service/shared/provider-settings.ts";
import { FileService } from "../../src/service/shared/session/files.ts";
import { SessionHistoryService } from "../../src/service/shared/session/session-history.ts";
import { SessionIndexService } from "../../src/service/shared/session/session-index.ts";
import { SessionMessageSyncService } from "../../src/service/shared/session/session-message-sync.ts";
import { SessionRuntimeService } from "../../src/service/shared/session/session-runtime.ts";
import { SessionService } from "../../src/service/shared/session/sessions.ts";
import { StartupService } from "../../src/service/shared/startup.ts";
import { TemplateCatalogService } from "../../src/service/shared/templates.ts";
import { QuotaService } from "../../src/service/shared/usage/quota.ts";
import { SessionUsageSnapshotService } from "../../src/service/shared/usage/session-usage-snapshot.ts";
import { UsageAccountingService } from "../../src/service/shared/usage/usage-accounting.ts";
import { UsageLimitService } from "../../src/service/shared/usage/usage-limits.ts";
import { StaffCatalogService } from "../../src/service/staff/catalog.ts";
import { KitSessionService } from "../../src/service/staff/kit-sessions.ts";
import type { DatabaseConnection } from "../../src/store/connect.ts";
import type { StoreDatabase } from "../../src/store/database.ts";
import type { SessionMessageStore } from "../../src/store/session-messages.ts";
import { createSqliteDatabase } from "../../src/store/sqlite.ts";

/** 同步构造测试夹具，首次业务操作前执行与生产相同的启动事务。 */
function fixtureDatabase(connection: DatabaseConnection, defaultMonthly: number | undefined): StoreDatabase {
	if (!("prepare" in connection)) return connection;
	const store = createSqliteDatabase(connection);
	let startup: Promise<void> | undefined;
	const ready = () => (startup ??= new StartupService(store).initialize(defaultMonthly));
	return {
		...store,
		read: async (work) => {
			await ready();
			return store.read(work);
		},
		write: async (work) => {
			await ready();
			return store.write(work);
		},
		transaction: async (work) => {
			await ready();
			return store.transaction(work);
		},
		insertEntityIfAbsent: async (entity, values, keys) => {
			await ready();
			return store.insertEntityIfAbsent(entity, values, keys);
		},
	};
}

export function createKitServices(
	config: ServerConfig,
	connection: DatabaseConnection,
	options: { messages?: SessionMessageStore; devices?: ReturnType<typeof openDevices> } = {},
): KitRuntimeServices & { close(): Promise<void> } {
	const database = fixtureDatabase(connection, config.quotaDefaultMonthly);
	const core = createInfrastructure(config, database);
	const { buffers, limiter, metrics } = core;
	const usageSnapshots = new SessionUsageSnapshotService(database);
	const providerRuntime = createProviderRuntime(config, usageSnapshots);
	const gateway = providerRuntime.gateway;
	const audit = new AuditService(database);
	const providerSettings = new ProviderSettingsService(config, providerRuntime, audit);
	const branding = new BrandingService(database, audit);
	const access = new AgentAccessService(database, config);
	const catalog = new CatalogService(database, access);
	const memberDirectory = new MemberDirectoryService(database);
	const sources = new AuthSourceRegistry(config, memberDirectory);
	const memberAuth = new MemberAuthService(memberDirectory, database, audit, config, sources);
	const oidcAuthService = new OidcAuthService(config, database, memberDirectory, audit, memberAuth, sources);
	const sessionIndex = new SessionIndexService(database, access);
	const operations = new OperationService(database);
	const templateCatalog = new TemplateCatalogService(database);
	const gate = new ConfirmGate(config);
	const adminAuthorization = new OidcAdminAuthorizationService(config);
	const adminSessions = new AdminSessionService(config, database, adminAuthorization);
	const resourceDrafts = new ResourceDraftService(config, gateway, database, gate, operations, audit);
	const resources = new CatalogResourceService(gateway);
	const history = new SessionHistoryService(gateway);
	const runtime = new SessionRuntimeService();
	const memberUsage = new MemberUsageService(usageSnapshots, memberDirectory, gateway, sessionIndex, database);
	const accounting = new UsageAccountingService(database);
	const usageLimits = new UsageLimitService(
		accounting,
		memberDirectory,
		sessionIndex,
		usageSnapshots,
		gateway,
		history,
		audit,
		buffers,
		config,
		database,
		runtime,
	);
	const sessionMessageSync = new SessionMessageSyncService(database, config, gateway, sessionIndex, options.messages);
	const sessions = new SessionService(
		gateway,
		history,
		buffers,
		sessionIndex,
		config,
		metrics,
		memberUsage,
		usageLimits,
		database,
		runtime,
		sessionMessageSync,
	);
	const files = new FileService(gateway, history, sessionIndex, access, database, audit, metrics);
	const adminCatalog = new AdminCatalogService(catalog, resources, audit, gate);
	const staffCatalog = new StaffCatalogService(catalog, gateway);
	const quota = new QuotaService(database, catalog, sessionIndex, audit, usageLimits);
	const groups = new GroupService(database, audit, gate, access);
	const listing = new TemplateListingService(templateCatalog, gateway, resources, audit, catalog, gate, database);
	const deletion = new TemplateDeletionService(templateCatalog, audit, catalog, gate, database);
	const templates = new TemplateService(
		templateCatalog,
		gateway,
		resources,
		audit,
		catalog,
		listing,
		deletion,
		database,
	);
	const kitSessions = new KitSessionService(
		audit,
		access,
		staffCatalog,
		files,
		gate,
		gateway,
		quota,
		sessionIndex,
		sessions,
		usageLimits,
		resources,
		memberDirectory,
	);
	if (Boolean(config.deviceWorker) !== Boolean(options.devices)) throw new Error("设备测试装配与配置不一致");
	const deviceDispatch = options.devices?.createDispatch(kitSessions, gateway, history, accounting);
	return {
		config,
		buffers,
		limiter,
		metrics,
		gateway,
		audit,
		branding: branding.records,
		catalog,
		sessionIndex,
		operations,
		async close() {
			try {
				await options.devices?.close();
				await sessions.closeStreams();
				await sessionMessageSync.onModuleDestroy();
			} finally {
				await core.close();
			}
		},
		gate,
		runner: operations,
		memberUsage,
		usageLimits,
		sessions,
		sessionMessageSync,
		scheduler: sessionMessageSync.scheduler,
		files,
		auditService: audit,
		brandingService: branding,
		adminCatalog,
		adminAgentAccess: new AdminAgentAccessService(database, access, audit),
		staffCatalog,
		kitSessions,
		...(deviceDispatch && { deviceDispatch }),
		providerAdmin: new ProviderAdminService(gateway, templateCatalog, memberUsage),
		providerSettings,
		memberAuth,
		oidcAuthService,
		confidentialOidc: new ConfidentialOidcService(config, database, oidcAuthService, adminSessions),
		adminSessions,
		legacyAdminOwnership: new LegacyAdminOwnershipService(
			config,
			database,
			gate,
			resourceDrafts,
			adminAuthorization,
			audit,
		),
		oidcAuth: config.oidc ? oidcAuthService : undefined,
		members: new MemberService(memberDirectory, audit, groups, memberUsage, database, config, oidcAuthService),
		groups,
		templates,
		templateUsage: new TemplateUsageService(templateCatalog, memberUsage, usageLimits),
		presetPacks: new PresetPackService(database, gateway, resources),
		eval: new EvalService(config),
		quota,
		resourceDrafts,
		debug: new DebugService(sessions, sessionIndex, sessionMessageSync, gateway, resources, gate, audit),
	};
}
