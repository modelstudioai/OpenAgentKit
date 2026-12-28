import { Inject, Injectable } from "@nestjs/common";
import { KitError } from "@openagentkit/sdk/protocol";
import { type BailianCredentials, redactSecrets, type ServerConfig } from "../../config.ts";
import type { ProviderRuntimeHandle } from "../../gateway/types.ts";
import { KIT_CONFIG, KIT_PROVIDER_RUNTIME } from "../../utils/injection-tokens.ts";
import {
	buildProviderSettingsView,
	deleteStoredProviderSettings,
	normalizeProviderApiKey,
	normalizeProviderBaseUrl,
	normalizeProviderWorkspaceId,
	type ProviderSettingsView,
	readStoredProviderSettings,
	writeStoredProviderSettings,
} from "../../utils/provider-settings.ts";
import { AuditService } from "./audit.ts";

export interface ProviderSettingsUpdateInput {
	baseUrl?: string | null;
	workspaceId?: string | null;
	apiKey?: string;
}

export interface ProviderSettingsTestResult {
	ok: boolean;
	message: string;
	agentCount?: number;
}

function parseCandidateFields(input: ProviderSettingsUpdateInput, current: BailianCredentials | undefined) {
	try {
		return {
			baseUrl: input.baseUrl === undefined ? current?.baseUrl : normalizeProviderBaseUrl(input.baseUrl),
			workspaceId:
				input.workspaceId === undefined ? current?.workspaceId : normalizeProviderWorkspaceId(input.workspaceId),
			incomingApiKey: normalizeProviderApiKey(input.apiKey),
		};
	} catch (error) {
		throw new KitError("invalid_request", error instanceof Error ? error.message : "百炼服务配置参数无效");
	}
}

function endpointChanged(
	next: { baseUrl?: string; workspaceId?: string },
	current: BailianCredentials | undefined,
): boolean {
	const currentBaseUrl = current?.baseUrl?.trim().replace(/\/+$/, "") || undefined;
	const currentWorkspaceId = current?.workspaceId?.trim() || undefined;
	return next.baseUrl !== currentBaseUrl || next.workspaceId !== currentWorkspaceId;
}

@Injectable()
export class ProviderSettingsService {
	private source: "override" | "env" | "none";
	private updatedAt?: string;
	private updatedBy?: string;

	constructor(
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
		@Inject(KIT_PROVIDER_RUNTIME) private readonly runtime: ProviderRuntimeHandle,
		@Inject(AuditService) private readonly audit: AuditService,
	) {
		const stored = readStoredProviderSettings(config.dataDir);
		if (stored) {
			this.source = "override";
			this.updatedAt = stored.updatedAt;
			this.updatedBy = stored.updatedBy;
		} else if (config.resolvedGateway === "sdk" && config.bailian) {
			this.source = "env";
		} else {
			this.source = "none";
		}
	}

	gatewayMode(): "sdk" | "mock" {
		return this.runtime.mode;
	}

	activeCredentials(): BailianCredentials | undefined {
		return this.runtime.credentials;
	}

	view(): ProviderSettingsView {
		return buildProviderSettingsView({
			mode: this.runtime.mode,
			source: this.source,
			credentials: this.runtime.credentials,
			updatedAt: this.updatedAt,
			updatedBy: this.updatedBy,
		});
	}

	private resolveCandidate(input: ProviderSettingsUpdateInput): {
		credentials: BailianCredentials;
		apiKeyUpdated: boolean;
	} {
		const current = this.runtime.credentials;
		const { baseUrl, workspaceId, incomingApiKey } = parseCandidateFields(input, current);
		if (!baseUrl && !workspaceId) {
			throw new KitError("invalid_request", "请至少填写 Base URL 或 Workspace ID 中的一项");
		}
		if (baseUrl && workspaceId) {
			throw new KitError("invalid_request", "Base URL 与 Workspace ID 请二选一，不要同时填写");
		}
		if (endpointChanged({ baseUrl, workspaceId }, current) && !incomingApiKey) {
			throw new KitError("invalid_request", "修改接入地址或 Workspace ID 时请重新填写 API Key");
		}
		const apiKey = incomingApiKey ?? current?.apiKey;
		if (!apiKey) {
			throw new KitError("invalid_request", "请填写百炼 API Key");
		}
		return {
			credentials: {
				apiKey,
				...(baseUrl ? { baseUrl } : {}),
				...(workspaceId ? { workspaceId } : {}),
			},
			apiKeyUpdated: Boolean(incomingApiKey),
		};
	}

	async update(input: ProviderSettingsUpdateInput, subject: string): Promise<ProviderSettingsView> {
		const { credentials, apiKeyUpdated } = this.resolveCandidate(input);
		const now = new Date().toISOString();
		writeStoredProviderSettings(this.config.dataDir, {
			version: 1,
			...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
			...(credentials.workspaceId ? { workspaceId: credentials.workspaceId } : {}),
			apiKey: credentials.apiKey,
			updatedAt: now,
			updatedBy: subject,
		});
		this.runtime.applyCredentials(credentials);
		this.source = "override";
		this.updatedAt = now;
		this.updatedBy = subject;
		await this.audit.append({
			subject,
			action: "provider_settings.update",
			target: "bailian",
			detail: {
				...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
				...(credentials.workspaceId ? { workspaceId: credentials.workspaceId } : {}),
				apiKeyUpdated,
			},
		});
		return this.view();
	}

	async test(input: ProviderSettingsUpdateInput): Promise<ProviderSettingsTestResult> {
		const { credentials } = this.resolveCandidate(input);
		try {
			const { agentCount } = await this.runtime.testCredentials(credentials);
			return {
				ok: true,
				message: `百炼服务已连通（检测到 ${agentCount} 个远端智能体）`,
				agentCount,
			};
		} catch (error) {
			const raw = error instanceof Error ? error.message : "百炼服务连通失败";
			return {
				ok: false,
				message: redactSecrets(raw).slice(0, 300),
			};
		}
	}

	async reset(subject: string): Promise<ProviderSettingsView> {
		deleteStoredProviderSettings(this.config.dataDir);
		const envCredentials = this.config.resolvedGateway === "sdk" ? this.config.bailian : undefined;
		this.runtime.applyCredentials(envCredentials);
		this.source = envCredentials ? "env" : "none";
		this.updatedAt = undefined;
		this.updatedBy = undefined;
		await this.audit.append({
			subject,
			action: "provider_settings.reset",
			target: "bailian",
			detail: { gateway: this.runtime.mode },
		});
		return this.view();
	}
}
