import { Controller, Inject } from "@nestjs/common";
import { KitError } from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "../../config.ts";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { SessionMessageSyncService } from "../../service/shared/session/session-message-sync.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";
import { verifyWebhookSignature } from "../../utils/webhook-signature.ts";
import { kitErrors as errors } from "./staff-schemas.ts";

const TERMINAL = new Set([
	"session.status_idled",
	"session.status_terminated",
	"session.thread_idled",
	"session.thread_terminated",
]);

const postBailianWebhookRoute = defineRoute({
	access: { kind: "public" },
	method: "post",
	path: "/api/kit/webhooks/bailian",
	tags: ["kit"],
	responses: {
		...errors,
		200: {
			description: "已接收。终态通知入队，其余类型只确认",
			content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } },
		},
		400: { description: "信封无法解析，或终态通知缺少会话编号" },
		401: { description: "签名无效或时间超出 5 分钟" },
		404: { description: "未配置可访问的回调地址，或尚未取得签名密钥" },
	},
});

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function webhookEnvelope(body: string) {
	try {
		return JSON.parse(body) as { type?: unknown; data?: { id?: unknown; type?: unknown } };
	} catch {
		throw new KitError("invalid_request", "回调信封无法解析");
	}
}

/** 百炼正式信封的事件名在 data.type，外层 type 固定为 event。测试门铃仍可用外层类型。 */
function eventName(envelope: { type?: unknown; data?: { type?: unknown } }): string | undefined {
	return text(envelope.data?.type) ?? text(envelope.type);
}

/** 百炼只把回调当门铃。验签后入队，立刻回复。未配置时返回 404。 */
@Controller()
export class KitWebhooksController {
	constructor(
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
		@Inject(SessionMessageSyncService) private readonly sessionMessageSync: SessionMessageSyncService,
	) {}

	@KitRoute(postBailianWebhookRoute)
	async postBailianWebhook(@KitInput() request: KitRequest<typeof postBailianWebhookRoute>) {
		const secret = this.config.webhookSigningSecret;
		if (!this.config.sessionMessageSync || !secret) throw new KitError("not_found", "路由不存在");
		const body = (await request.body()).toString("utf8");
		const signed = verifyWebhookSignature({
			secret,
			webhookId: request.header("webhook-id") ?? "",
			timestamp: request.header("webhook-timestamp") ?? "",
			signature: request.header("webhook-signature") ?? "",
			body,
		});
		if (!signed) throw new KitError("unauthorized", "回调签名无效");

		const envelope = webhookEnvelope(body);
		const type = eventName(envelope);
		if (type && TERMINAL.has(type)) {
			const sessionId = text(envelope.data?.id);
			if (!sessionId) throw new KitError("invalid_request", "终态通知缺少会话编号");
			await this.sessionMessageSync.accept({
				webhookId: request.header("webhook-id") ?? "",
				sessionId,
				triggerType: type,
			});
			this.sessionMessageSync.wake();
		}
		return request.json({ ok: true as const }, 200);
	}
}
