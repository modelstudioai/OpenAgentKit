import { Controller, Inject, Optional } from "@nestjs/common";
import type { DeviceDispatchService } from "@openagentkit/device-server";
import { KitError } from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "../../config.ts";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { SessionMessageSyncService } from "../../service/shared/session/session-message-sync.ts";
import { KIT_CONFIG, KIT_DEVICE_DISPATCH } from "../../utils/injection-tokens.ts";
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
		400: { description: "信封无法解析、通知身份不一致或终态通知缺少会话编号" },
		401: { description: "签名无效或时间超出 5 分钟" },
		404: { description: "未启用消息同步或设备回调，或尚未取得签名密钥" },
	},
});

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function webhookEnvelope(body: string) {
	try {
		const parsed = JSON.parse(body);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
		return parsed as { id?: unknown; type?: unknown; data?: { id?: unknown; type?: unknown } };
	} catch {
		throw new KitError("invalid_request", "回调信封无法解析");
	}
}

/** 正式信封的事件名在 data.type。兼容消息同步使用的旧式信封，设备通知还要核对已签名的外层身份。 */
function terminalNotification(body: string, webhookId: string, checkIdentity: boolean) {
	const envelope = webhookEnvelope(body);
	const triggerType = text(envelope.data?.type) ?? text(envelope.type);
	if (!triggerType || !TERMINAL.has(triggerType)) return;
	const sessionId = text(envelope.data?.id);
	if (!sessionId) throw new KitError("invalid_request", "终态通知缺少会话编号");
	if (checkIdentity && envelope.id !== undefined && envelope.id !== webhookId)
		throw new KitError("invalid_request", "回调通知编号与签名身份不一致");
	return { webhookId, sessionId, triggerType };
}

/** 百炼只把回调当门铃。验签后入队，立刻回复。未配置时返回 404。 */
@Controller()
export class KitWebhooksController {
	constructor(
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
		@Inject(SessionMessageSyncService) private readonly sessionMessageSync: SessionMessageSyncService,
		@Optional() @Inject(KIT_DEVICE_DISPATCH) private readonly deviceDispatch?: DeviceDispatchService,
	) {}

	@KitRoute(postBailianWebhookRoute)
	async postBailianWebhook(@KitInput() request: KitRequest<typeof postBailianWebhookRoute>) {
		const secret = this.config.webhookSigningSecret;
		if ((!this.config.sessionMessageSync && !this.config.deviceWorker) || !secret)
			throw new KitError("not_found", "路由不存在");
		const webhookId = request.header("webhook-id") ?? "";
		const body = (await request.body()).toString("utf8");
		const signed = verifyWebhookSignature({
			secret,
			webhookId,
			timestamp: request.header("webhook-timestamp") ?? "",
			signature: request.header("webhook-signature") ?? "",
			body,
		});
		if (!signed) throw new KitError("unauthorized", "回调签名无效");

		const notification = terminalNotification(body, webhookId, Boolean(this.config.deviceWorker));
		if (notification) {
			if (this.config.deviceWorker) {
				if (!this.deviceDispatch) throw new KitError("provider_error", "后台设备通知暂时不可用", { retryable: true });
				this.deviceDispatch.acceptNotification(webhookId, notification.sessionId);
			}
			if (this.config.sessionMessageSync) {
				await this.sessionMessageSync.accept(notification);
				this.sessionMessageSync.wake();
			}
		}
		return request.json({ ok: true as const }, 200);
	}
}
