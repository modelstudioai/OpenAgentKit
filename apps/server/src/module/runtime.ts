import { type DynamicModule, type FactoryProvider, Global, Module } from "@nestjs/common";
import type { DeviceApplication } from "@openagentkit/device-sdk/channel";
import type { DeviceRoutingPolicy } from "@openagentkit/device-sdk/routing";
import type { DeviceDispatchService } from "@openagentkit/device-server";
import type { KitRuntimeServices } from "../app-env.ts";
import type { ServerConfig } from "../config.ts";
import type { ProviderGateway, ProviderRuntimeHandle } from "../gateway/types.ts";
import { AdminAgentAccessService } from "../service/admin/catalog/agent-access.ts";
import { AdminCatalogService } from "../service/admin/catalog/catalog.ts";
import { PresetPackService } from "../service/admin/catalog/preset-packs.ts";
import { TemplateDeletionService } from "../service/admin/catalog/template-deletion.ts";
import { TemplateListingService } from "../service/admin/catalog/template-listing.ts";
import { TemplateService } from "../service/admin/catalog/templates.ts";
import { DebugService } from "../service/admin/debug.ts";
import { EvalService } from "../service/admin/eval.ts";
import { LegacyAdminOwnershipService } from "../service/admin/legacy-admin-ownership.ts";
import { GroupService } from "../service/admin/member/groups.ts";
import { MemberService } from "../service/admin/member/members.ts";
import { ProviderAdminService } from "../service/admin/provider-admin.ts";
import { ResourceDraftService } from "../service/admin/resource-draft/resource-drafts.ts";
import { TemplateUsageService } from "../service/admin/template-usage.ts";
import { AdminSessionService } from "../service/shared/admin-session.ts";
import { AgentAccessService } from "../service/shared/agent-access.ts";
import { AuditService } from "../service/shared/audit.ts";
import { loadAuthBaseline } from "../service/shared/auth-baseline.ts";
import { AuthSourceRegistry, type LoginExtension, registerLogins } from "../service/shared/auth-sources.ts";
import { BrandingService } from "../service/shared/branding.ts";
import { CatalogService } from "../service/shared/catalog.ts";
import { CatalogResourceService } from "../service/shared/catalog-resources.ts";
import { ConfidentialOidcService } from "../service/shared/confidential-oidc.ts";
import { ConfirmGate } from "../service/shared/confirm-gate.ts";
import { MemberAuthService } from "../service/shared/member-auth.ts";
import { MemberDirectoryService } from "../service/shared/member-directory.ts";
import { MemberUsageService } from "../service/shared/member-usage.ts";
import { OidcAdminAuthorizationService } from "../service/shared/oidc-admin-authorization.ts";
import { OidcAuthService } from "../service/shared/oidc-auth.ts";
import { OperationService } from "../service/shared/operations.ts";
import { ProviderSettingsService } from "../service/shared/provider-settings.ts";
import { FileService } from "../service/shared/session/files.ts";
import { SessionHistoryService } from "../service/shared/session/session-history.ts";
import { SessionIndexService } from "../service/shared/session/session-index.ts";
import { SessionMessageSyncService } from "../service/shared/session/session-message-sync.ts";
import { SessionRuntimeService } from "../service/shared/session/session-runtime.ts";
import { SessionService } from "../service/shared/session/sessions.ts";
import { TemplateCatalogService } from "../service/shared/templates.ts";
import { QuotaService } from "../service/shared/usage/quota.ts";
import { SessionUsageSnapshotService } from "../service/shared/usage/session-usage-snapshot.ts";
import { UsageAccountingService } from "../service/shared/usage/usage-accounting.ts";
import { UsageLimitService } from "../service/shared/usage/usage-limits.ts";
import { StaffCatalogService } from "../service/staff/catalog.ts";
import { KitSessionService } from "../service/staff/kit-sessions.ts";
import { StoreDatabase } from "../store/database.ts";
import {
	KIT_CONFIG,
	KIT_DEVICE_APP,
	KIT_DEVICE_DISPATCH,
	KIT_DEVICE_HOST,
	KIT_DEVICE_QUEUE,
	KIT_EVENT_BUFFERS,
	KIT_GATEWAY_MODE,
	KIT_METRICS,
	KIT_PROVIDER_GATEWAY,
	KIT_PROVIDER_RUNTIME,
	KIT_RATE_LIMITER,
	KIT_SERVICES,
} from "../utils/injection-tokens.ts";
import { loadDeviceModule } from "./device-host.ts";
import type { openDevices } from "./device-runtime.ts";
import { createProviderRuntime } from "./gateways.ts";
import { connectDatabase, createInfrastructure, type Infrastructure } from "./infrastructure.ts";

const sharedServices = [
	AdminSessionService,
	OidcAdminAuthorizationService,
	AuditService,
	AgentAccessService,
	BrandingService,
	CatalogService,
	MemberDirectoryService,
	OperationService,
	ProviderSettingsService,
	SessionIndexService,
	SessionUsageSnapshotService,
	ConfirmGate,
];

@Global()
@Module({ providers: sharedServices, exports: sharedServices })
class InfrastructureModule {}

function infrastructureModule(core: Infrastructure): DynamicModule {
	const providers = [
		{ provide: StoreDatabase, useValue: core.database },
		{ provide: KIT_CONFIG, useValue: core.config },
		{ provide: KIT_EVENT_BUFFERS, useValue: core.buffers },
		{ provide: KIT_RATE_LIMITER, useValue: core.limiter },
		{ provide: KIT_METRICS, useValue: core.metrics },
		{
			provide: KIT_PROVIDER_RUNTIME,
			inject: [KIT_CONFIG, SessionUsageSnapshotService],
			useFactory: createProviderRuntime,
		},
		{
			provide: KIT_PROVIDER_GATEWAY,
			inject: [KIT_PROVIDER_RUNTIME],
			useFactory: (runtime: ProviderRuntimeHandle) => runtime.gateway,
		},
		{
			provide: KIT_GATEWAY_MODE,
			inject: [KIT_PROVIDER_RUNTIME],
			useFactory: (runtime: ProviderRuntimeHandle) => runtime.mode,
		},
	];
	return { module: InfrastructureModule, providers, exports: providers.map(({ provide }) => provide) };
}

@Module({
	providers: [
		MemberService,
		AuthSourceRegistry,
		MemberAuthService,
		OidcAuthService,
		ConfidentialOidcService,
		GroupService,
		MemberUsageService,
	],
	exports: [
		MemberService,
		MemberAuthService,
		OidcAuthService,
		ConfidentialOidcService,
		GroupService,
		MemberUsageService,
	],
})
class MemberModule {}

@Module({
	providers: [
		AdminCatalogService,
		AdminAgentAccessService,
		StaffCatalogService,
		CatalogResourceService,
		TemplateService,
		TemplateCatalogService,
		TemplateListingService,
		TemplateDeletionService,
		PresetPackService,
	],
	exports: [
		AdminCatalogService,
		AdminAgentAccessService,
		StaffCatalogService,
		CatalogResourceService,
		TemplateCatalogService,
		TemplateService,
		PresetPackService,
	],
})
class CatalogModule {}

@Module({
	imports: [MemberModule, CatalogModule],
	providers: [
		SessionHistoryService,
		SessionRuntimeService,
		SessionMessageSyncService,
		FileService,
		UsageAccountingService,
		UsageLimitService,
		QuotaService,
		SessionService,
		KitSessionService,
	],
	exports: [
		FileService,
		UsageLimitService,
		QuotaService,
		SessionService,
		KitSessionService,
		SessionMessageSyncService,
		SessionHistoryService,
		UsageAccountingService,
	],
})
class SessionModule {}

@Module({ providers: [ResourceDraftService], exports: [ResourceDraftService] })
class ResourceDraftModule {}

@Module({
	imports: [SessionModule, MemberModule, CatalogModule, ResourceDraftModule],
	providers: [ProviderAdminService, DebugService, EvalService, TemplateUsageService, LegacyAdminOwnershipService],
	exports: [ProviderAdminService, DebugService, EvalService, TemplateUsageService, LegacyAdminOwnershipService],
})
class AdminModule {}

function runtimeServicesProvider(core: Infrastructure): FactoryProvider<KitRuntimeServices> {
	return {
		provide: KIT_SERVICES,
		inject: [
			ConfirmGate,
			OperationService,
			CatalogService,
			SessionIndexService,
			KIT_PROVIDER_GATEWAY,
			MemberService,
			MemberAuthService,
			OidcAuthService,
			ConfidentialOidcService,
			AdminSessionService,
			LegacyAdminOwnershipService,
			GroupService,
			MemberUsageService,
			FileService,
			UsageLimitService,
			QuotaService,
			SessionService,
			SessionMessageSyncService,
			TemplateService,
			PresetPackService,
			ResourceDraftService,
			DebugService,
			EvalService,
			AuditService,
			BrandingService,
			AdminCatalogService,
			AdminAgentAccessService,
			StaffCatalogService,
			KitSessionService,
			{ token: KIT_DEVICE_DISPATCH, optional: true },
			ProviderAdminService,
			ProviderSettingsService,
			TemplateUsageService,
		],
		useFactory: (
			gate: ConfirmGate,
			operations: OperationService,
			catalog: CatalogService,
			sessionIndex: SessionIndexService,
			gateway: ProviderGateway,
			members: MemberService,
			memberAuth: MemberAuthService,
			oidcAuthService: OidcAuthService,
			confidentialOidc: ConfidentialOidcService,
			adminSessions: AdminSessionService,
			legacyAdminOwnership: LegacyAdminOwnershipService,
			groups: GroupService,
			memberUsage: MemberUsageService,
			files: FileService,
			usageLimits: UsageLimitService,
			quota: QuotaService,
			sessions: SessionService,
			sessionMessageSync: SessionMessageSyncService,
			templates: TemplateService,
			presetPacks: PresetPackService,
			resourceDrafts: ResourceDraftService,
			debug: DebugService,
			evaluation: EvalService,
			auditService: AuditService,
			brandingService: BrandingService,
			adminCatalog: AdminCatalogService,
			adminAgentAccess: AdminAgentAccessService,
			staffCatalog: StaffCatalogService,
			kitSessions: KitSessionService,
			deviceDispatch: DeviceDispatchService | undefined,
			providerAdmin: ProviderAdminService,
			providerSettings: ProviderSettingsService,
			templateUsage: TemplateUsageService,
		) => ({
			config: core.config,
			buffers: core.buffers,
			limiter: core.limiter,
			metrics: core.metrics,
			gateway,
			audit: auditService,
			branding: brandingService.records,
			catalog,
			sessionIndex,
			operations,
			gate,
			runner: operations,
			members,
			memberAuth,
			oidcAuthService,
			confidentialOidc,
			adminSessions,
			legacyAdminOwnership,
			oidcAuth: oidcAuthService,
			groups,
			memberUsage,
			files,
			usageLimits,
			quota,
			sessions,
			sessionMessageSync,
			scheduler: sessionMessageSync.scheduler,
			templates,
			presetPacks,
			resourceDrafts,
			debug,
			eval: evaluation,
			auditService,
			brandingService,
			adminCatalog,
			adminAgentAccess,
			staffCatalog,
			kitSessions,
			...(deviceDispatch && { deviceDispatch }),
			providerAdmin,
			providerSettings,
			templateUsage,
		}),
	};
}

@Global()
@Module({
	imports: [MemberModule, SessionModule, CatalogModule, ResourceDraftModule, AdminModule],
	exports: [MemberModule, SessionModule, CatalogModule, ResourceDraftModule, AdminModule],
})
class KitRuntimeModule {}

type Devices = ReturnType<typeof openDevices>;

function deviceProviders(devices: Devices) {
	return [
		{ provide: KIT_DEVICE_QUEUE, useValue: devices.queue },
		{ provide: KIT_DEVICE_HOST, useValue: devices.createHost },
		{
			provide: KIT_DEVICE_DISPATCH,
			inject: [KitSessionService, KIT_PROVIDER_GATEWAY, SessionHistoryService, UsageAccountingService],
			useFactory: devices.createDispatch,
		},
	];
}

export async function createManagedRuntime(
	config: ServerConfig,
	extensions: readonly LoginExtension[] = [],
	deviceRouting?: DeviceRoutingPolicy,
	application?: DeviceApplication,
) {
	const { authMode, passwordLogin, oidc } = config;
	if (typeof passwordLogin !== "boolean" || authMode !== (oidc ? "oidc" : "member")) {
		throw new Error("员工端登录模式与认证配置不一致");
	}
	if (oidc && (!oidc.issuer || !oidc.clientId || !oidc.audience)) throw new Error("缺少 Keycloak OIDC 配置");
	const optional = config.deviceWorker ? await loadDeviceModule() : undefined;
	const database = await connectDatabase(config);
	let devices: Devices | undefined;
	try {
		const effective = registerLogins(await loadAuthBaseline(database, config), extensions);
		const core = createInfrastructure(effective, database);
		if (optional && config.deviceWorker)
			devices = optional.openDevices(config.deviceWorker, deviceRouting, application);
		const extra = [
			...(devices ? deviceProviders(devices) : []),
			...(devices && application ? [{ provide: KIT_DEVICE_APP, useValue: application }] : []),
		];
		const module: DynamicModule = {
			module: KitRuntimeModule,
			imports: [infrastructureModule(core)],
			providers: [...extra, runtimeServicesProvider(core)],
			exports: [KIT_SERVICES, ...extra.map(({ provide }) => provide)],
		};
		return {
			module,
			controllers: devices?.controllers,
			close: () => (devices ? devices.close().finally(core.close) : core.close()),
		};
	} catch (error) {
		await devices?.close().catch(() => undefined);
		await database.close().catch(() => undefined);
		throw error;
	}
}
