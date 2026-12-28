import { Controller, Inject } from "@nestjs/common";
import { KitError } from "@openagentkit/sdk/protocol";
import type { BailianCredentials, ServerConfig } from "../../config.ts";
import { workspaceBaseUrl } from "../../gateway/bailian/bailian-rest.ts";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { ProviderSettingsService } from "../../service/shared/provider-settings.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";
import {
	probeWebhookEndpoint,
	readWebhookSettings,
	type WebhookSettingsView,
	webhookCallbackUrl,
} from "../../utils/webhook-endpoint.ts";
import { adminErrors as errors } from "./admin-schemas.ts";

const WebhookSettingsSchema = z.object({
	publicUrl: z.string().optional(),
	callbackUrl: z.string().optional(),
	status: z.enum(["unconfigured", "active", "error"]),
	probeStatus: z.enum(["ok", "failed", "untested"]).optional(),
	detail: z.string().optional(),
	checkedAt: z.string().optional(),
});

const getWebhookRoute = defineRoute({
	access: { kind: "admin" },
	method: "get",
	path: "/api/admin/webhook",
	tags: ["admin"],
	responses: {
		200: {
			description: "当前生效的回调地址，来自 KIT_WEBHOOK_PUBLIC_URL。未配置时 status 为 unconfigured",
			content: { "application/json": { schema: z.object({ data: WebhookSettingsSchema }) } },
		},
		...errors,
	},
});

const putWebhookRoute = defineRoute({
	access: { kind: "admin" },
	method: "put",
	path: "/api/admin/webhook",
	tags: ["admin"],
	request: {
		body: {
			content: {
				"application/json": { schema: z.object({ publicUrl: z.string().trim().min(1).max(2048) }) },
			},
		},
	},
	responses: {
		200: {
			description: "已拒绝。回调地址只来自环境变量",
			content: { "application/json": { schema: z.object({ data: WebhookSettingsSchema }) } },
		},
		...errors,
	},
});

const postWebhookTestRoute = defineRoute({
	access: { kind: "admin" },
	method: "post",
	path: "/api/admin/webhook/test",
	tags: ["admin"],
	responses: {
		200: {
			description: "向已登记地址发送一次测试。失败记在 probeStatus 与 detail，不返回密钥",
			content: { "application/json": { schema: z.object({ data: WebhookSettingsSchema }) } },
		},
		...errors,
	},
});

function viewOf(config: ServerConfig, credentials: BailianCredentials | undefined): WebhookSettingsView {
	const publicUrl = config.webhookPublicUrl;
	if (!publicUrl || !config.sessionMessageSync) return { status: "unconfigured", ...(publicUrl ? { publicUrl } : {}) };
	const callbackUrl = webhookCallbackUrl(publicUrl);
	const serviceUrl = credentials ? workspaceBaseUrl(credentials) : "";
	const stored = readWebhookSettings(config.dataDir, callbackUrl, serviceUrl);
	const sameEndpoint = stored.callbackUrl === callbackUrl;
	return {
		publicUrl,
		callbackUrl,
		status: sameEndpoint && stored.status === "error" ? "error" : "active",
		probeStatus: sameEndpoint ? (stored.probeStatus ?? "untested") : "untested",
		...(sameEndpoint && stored.detail ? { detail: stored.detail } : {}),
		...(sameEndpoint && stored.checkedAt ? { checkedAt: stored.checkedAt } : {}),
	};
}

function assertWebhookTestable(
	config: ServerConfig,
	gatewayMode: "sdk" | "mock",
	credentials: BailianCredentials | undefined,
) {
	if (gatewayMode === "mock") {
		throw new KitError("conflict", "Mock 网关未启用云端回调，不能测试");
	}
	if (config.sessionMessageSyncMode !== "webhook" || !config.sessionMessageSync) {
		throw new KitError("conflict", "当前未启用回调同步，不能测试");
	}
	if (!credentials) throw new KitError("conflict", "未配置百炼凭据，不能测试回调");
	if (!config.webhookPublicUrl?.trim()) throw new KitError("conflict", "尚未配置回调公网地址");
}

/** 管理端只展示环境变量里的回调地址。签名密钥只留在数据目录，响应里不出现。 */
@Controller()
export class AdminWebhookController {
	constructor(
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
		@Inject(ProviderSettingsService) private readonly providerSettings: ProviderSettingsService,
	) {}

	@KitRoute(getWebhookRoute)
	getWebhook(@KitInput() request: KitRequest<typeof getWebhookRoute>) {
		return request.json({ data: viewOf(this.config, this.providerSettings.activeCredentials()) }, 200);
	}

	@KitRoute(putWebhookRoute)
	putWebhook(@KitInput() _request: KitRequest<typeof putWebhookRoute>): never {
		throw new KitError("conflict", "回调公网地址只由 KIT_WEBHOOK_PUBLIC_URL 配置");
	}

	@KitRoute(postWebhookTestRoute)
	async postWebhookTest(@KitInput() request: KitRequest<typeof postWebhookTestRoute>) {
		const credentials = this.providerSettings.activeCredentials();
		assertWebhookTestable(this.config, this.providerSettings.gatewayMode(), credentials);
		try {
			const data = await probeWebhookEndpoint({
				dataDir: this.config.dataDir,
				publicUrl: this.config.webhookPublicUrl ?? "",
				credentials: credentials!,
			});
			return request.json({ data }, 200);
		} catch (error) {
			const message = error instanceof Error ? error.message : "回调地址保存失败";
			throw new KitError(message.includes("尚未登记") ? "conflict" : "invalid_request", message);
		}
	}
}
