import { type OpenAPIHono, z } from "@hono/zod-openapi";
import { KitError } from "@openagentkit/sdk/protocol";
import type { AppEnv, KitServices } from "../app-env.ts";
import { requireAdminWrite } from "../services/identity.ts";
import {
	probeWebhookEndpoint,
	readWebhookSettings,
	type WebhookSettingsView,
	webhookCallbackUrl,
} from "../services/webhook-endpoint.ts";

const errorBody = z.object({
	error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean().optional() }),
});
const errors = {
	400: { description: "invalid_request", content: { "application/json": { schema: errorBody } } },
	401: { description: "管理端未认证", content: { "application/json": { schema: errorBody } } },
	403: { description: "forbidden", content: { "application/json": { schema: errorBody } } },
	409: { description: "conflict", content: { "application/json": { schema: errorBody } } },
};

const WebhookSettingsSchema = z.object({
	publicUrl: z.string().optional(),
	callbackUrl: z.string().optional(),
	status: z.enum(["unconfigured", "active", "error"]),
	detail: z.string().optional(),
	checkedAt: z.string().optional(),
});

function viewOf(services: KitServices): WebhookSettingsView {
	const publicUrl = services.config.webhookPublicUrl;
	if (!publicUrl || !services.config.sessionMessageSync)
		return { status: "unconfigured", ...(publicUrl ? { publicUrl } : {}) };
	const callbackUrl = webhookCallbackUrl(publicUrl);
	const stored = readWebhookSettings(services.config.dataDir);
	const sameEndpoint = stored.callbackUrl === callbackUrl;
	return {
		publicUrl,
		callbackUrl,
		status: sameEndpoint && stored.status === "error" ? "error" : "active",
		...(sameEndpoint && stored.detail ? { detail: stored.detail } : {}),
		...(sameEndpoint && stored.checkedAt ? { checkedAt: stored.checkedAt } : {}),
	};
}

function fail(error: unknown): never {
	const message = error instanceof Error ? error.message : "回调地址保存失败";
	throw new KitError(message.includes("尚未登记") ? "conflict" : "invalid_request", message);
}

/** 管理端只展示环境变量里的回调地址。签名密钥只留在数据目录，响应里不出现。 */
export function registerWebhookSettingsRoutes(app: OpenAPIHono<AppEnv>) {
	app.openapi(
		{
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
		},
		(c) => c.json({ data: viewOf(c.get("services")) }, 200),
	);

	app.openapi(
		{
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
		},
		(c) => {
			requireAdminWrite(c, c.get("services").config);
			throw new KitError("conflict", "回调公网地址只由 KIT_WEBHOOK_PUBLIC_URL 配置");
		},
	);

	app.openapi(
		{
			method: "post",
			path: "/api/admin/webhook/test",
			tags: ["admin"],
			responses: {
				200: {
					description: "向已登记地址发送一次测试。失败记在 status 与 detail，不返回密钥",
					content: { "application/json": { schema: z.object({ data: WebhookSettingsSchema }) } },
				},
				...errors,
			},
		},
		async (c) => {
			const services = c.get("services");
			requireAdminWrite(c, services.config);
			const credentials = services.config.bailian;
			if (!credentials) throw new KitError("conflict", "未配置百炼凭据，不能测试回调");
			try {
				const data = await probeWebhookEndpoint({
					dataDir: services.config.dataDir,
					publicUrl: services.config.webhookPublicUrl ?? "",
					credentials,
				});
				return c.json({ data }, 200);
			} catch (error) {
				fail(error);
			}
		},
	);
}
