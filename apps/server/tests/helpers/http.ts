import type { Server } from "node:http";
import { Global, type INestApplication, Module } from "@nestjs/common";
import { afterEach } from "vitest";
import type { KitRuntimeServices } from "../../src/app-env.ts";
import { createHttpApplication } from "../../src/module/application.ts";
import { loadDeviceModule } from "../../src/module/device-host.ts";
import { AdminAgentAccessService } from "../../src/service/admin/catalog/agent-access.ts";
import { AdminCatalogService } from "../../src/service/admin/catalog/catalog.ts";
import { PresetPackService } from "../../src/service/admin/catalog/preset-packs.ts";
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
import { AuditService } from "../../src/service/shared/audit.ts";
import { BrandingService } from "../../src/service/shared/branding.ts";
import { ConfidentialOidcService } from "../../src/service/shared/confidential-oidc.ts";
import { MemberAuthService } from "../../src/service/shared/member-auth.ts";
import { MemberUsageService } from "../../src/service/shared/member-usage.ts";
import { OidcAuthService } from "../../src/service/shared/oidc-auth.ts";
import { ProviderSettingsService } from "../../src/service/shared/provider-settings.ts";
import { FileService } from "../../src/service/shared/session/files.ts";
import { SessionMessageSyncService } from "../../src/service/shared/session/session-message-sync.ts";
import { SessionService } from "../../src/service/shared/session/sessions.ts";
import { QuotaService } from "../../src/service/shared/usage/quota.ts";
import { UsageLimitService } from "../../src/service/shared/usage/usage-limits.ts";
import { StaffCatalogService } from "../../src/service/staff/catalog.ts";
import { KitSessionService } from "../../src/service/staff/kit-sessions.ts";
import {
	KIT_CONFIG,
	KIT_DEVICE_DISPATCH,
	KIT_EVENT_BUFFERS,
	KIT_GATEWAY_MODE,
	KIT_METRICS,
	KIT_RATE_LIMITER,
} from "../../src/utils/injection-tokens.ts";

const running = new Set<Promise<{ app: INestApplication; origin: string }>>();

async function listen(services: KitRuntimeServices) {
	@Global()
	@Module({})
	class FixtureModule {}
	const providers = [
		[AuditService, services.auditService],
		[AdminSessionService, services.adminSessions],
		[LegacyAdminOwnershipService, services.legacyAdminOwnership],
		[BrandingService, services.brandingService],
		[AdminCatalogService, services.adminCatalog],
		[AdminAgentAccessService, services.adminAgentAccess],
		[StaffCatalogService, services.staffCatalog],
		[DebugService, services.debug],
		[EvalService, services.eval],
		[FileService, services.files],
		[GroupService, services.groups],
		[KitSessionService, services.kitSessions],
		...(services.deviceDispatch ? [[KIT_DEVICE_DISPATCH, services.deviceDispatch] as const] : []),
		[MemberAuthService, services.memberAuth],
		[OidcAuthService, services.oidcAuthService],
		[ConfidentialOidcService, services.confidentialOidc],
		[MemberUsageService, services.memberUsage],
		[MemberService, services.members],
		[PresetPackService, services.presetPacks],
		[ProviderAdminService, services.providerAdmin],
		[ProviderSettingsService, services.providerSettings],
		[QuotaService, services.quota],
		[ResourceDraftService, services.resourceDrafts],
		[SessionService, services.sessions],
		[SessionMessageSyncService, services.sessionMessageSync],
		[TemplateUsageService, services.templateUsage],
		[TemplateService, services.templates],
		[UsageLimitService, services.usageLimits],
		[KIT_CONFIG, services.config],
		[KIT_GATEWAY_MODE, services.gateway.mode],
		[KIT_EVENT_BUFFERS, services.buffers],
		[KIT_METRICS, services.metrics],
		[KIT_RATE_LIMITER, services.limiter],
	] as const;
	const controllers = services.deviceDispatch ? (await loadDeviceModule()).deviceControllers : undefined;
	const app = await createHttpApplication(
		{
			module: FixtureModule,
			providers: providers.map(([provide, useValue]) => ({ provide, useValue })),
			exports: providers.map(([provide]) => provide),
		},
		undefined,
		controllers,
	);
	try {
		await app.listen(0, "127.0.0.1");
		const address = (app.getHttpServer() as Server).address();
		if (!address || typeof address === "string") throw new Error("测试 Server 未绑定回环端口");
		return { app, origin: `http://127.0.0.1:${address.port}` };
	} catch (error) {
		await app.close();
		throw error;
	}
}

afterEach(async () => {
	const pending = [...running];
	running.clear();
	const results = await Promise.allSettled(pending);
	await Promise.all(results.flatMap((item) => (item.status === "fulfilled" ? [item.value.app.close()] : [])));
});

/** 夹具先注入服务，再在首次请求时启动真实 Nest HTTP 监听。 */
export function createTestApp(services: KitRuntimeServices) {
	let instance: Promise<{ app: INestApplication; origin: string }> | undefined;
	return {
		async request(input: string | URL | Request, init?: RequestInit) {
			if (!instance) {
				instance = listen(services);
				running.add(instance);
			}
			const { origin } = await instance;
			if (input instanceof Request) {
				const source = new URL(input.url);
				return fetch(new Request(new URL(source.pathname + source.search, origin), input), init);
			}
			return fetch(new URL(input, origin), init);
		},
	};
}
