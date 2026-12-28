import type { BailianCredentials, ServerConfig } from "../config.ts";
import { createSdkGateway as createSdkAdapter } from "../gateway/bailian/sdk.ts";
import { installPublicationTransport } from "../gateway/bailian/sdk-agent-publication.ts";
import { createMockGateway as createMockAdapter } from "../gateway/mock/mock.ts";
import type { ProviderGateway, ProviderRuntimeHandle } from "../gateway/types.ts";
import { ResourceDraftAssets } from "../service/admin/resource-draft/uploads/resource-draft-assets.ts";
import type { SessionUsageSnapshotService } from "../service/shared/usage/session-usage-snapshot.ts";
import { readStoredProviderSettings, storedToCredentials } from "../utils/provider-settings.ts";

const createAssets = (assetRoot: string) => new ResourceDraftAssets(assetRoot);

installPublicationTransport();

export function createSdkGateway(credentials: BailianCredentials) {
	return createSdkAdapter(credentials, createAssets);
}

export function createMockGateway(options?: Parameters<typeof createMockAdapter>[1]) {
	return createMockAdapter(createAssets, options);
}

function createGatewayFor(
	config: ServerConfig,
	snapshots: SessionUsageSnapshotService,
	credentials: BailianCredentials | undefined,
): ProviderGateway {
	if (credentials?.apiKey && (credentials.baseUrl || credentials.workspaceId)) {
		return createSdkGateway(credentials);
	}
	return createMockGateway({
		fileScanDelayMs: config.mockFileScanDelayMs,
		telemetry: {
			byAgent: () => snapshots.telemetryByAgent(),
			bySession: (id) => snapshots.telemetryBySession(id),
			byAgentHour: () => snapshots.telemetryByAgentHour(),
		},
	});
}

export function createGateway(config: ServerConfig, snapshots: SessionUsageSnapshotService): ProviderGateway {
	return createGatewayFor(config, snapshots, config.resolvedGateway === "sdk" ? config.bailian : undefined);
}

/** 创建可热切换的 Provider 运行时：所有业务服务共享同一个代理实例，管理端更新凭据后立即生效且不改写进程环境。 */
export function createProviderRuntime(
	config: ServerConfig,
	snapshots: SessionUsageSnapshotService,
): ProviderRuntimeHandle {
	const stored = readStoredProviderSettings(config.dataDir);
	const initialCredentials = stored
		? storedToCredentials(stored)
		: config.resolvedGateway === "sdk"
			? config.bailian
			: undefined;
	const state: { gateway: ProviderGateway; credentials?: BailianCredentials } = {
		gateway: createGatewayFor(config, snapshots, initialCredentials),
		credentials: initialCredentials,
	};
	const gateway = new Proxy({} as ProviderGateway, {
		get(_target, prop) {
			return Reflect.get(state.gateway, prop, state.gateway);
		},
		set(_target, prop, value) {
			return Reflect.set(state.gateway, prop, value, state.gateway);
		},
		defineProperty(_target, prop, descriptor) {
			return Reflect.defineProperty(state.gateway, prop, descriptor);
		},
		deleteProperty(_target, prop) {
			return Reflect.deleteProperty(state.gateway, prop);
		},
		has(_target, prop) {
			return Reflect.has(state.gateway, prop);
		},
		ownKeys() {
			return Reflect.ownKeys(state.gateway);
		},
		getOwnPropertyDescriptor(_target, prop) {
			const desc = Reflect.getOwnPropertyDescriptor(state.gateway, prop);
			return desc ? { ...desc, configurable: true } : undefined;
		},
	});
	return {
		gateway,
		get mode() {
			return state.gateway.mode;
		},
		get credentials() {
			return state.credentials;
		},
		applyCredentials(credentials) {
			state.credentials = credentials;
			state.gateway = createGatewayFor(config, snapshots, credentials);
		},
		async testCredentials(credentials) {
			const probe = createSdkGateway(credentials);
			const agents = await probe.listRemoteAgents();
			return { agentCount: agents.length };
		},
	};
}
