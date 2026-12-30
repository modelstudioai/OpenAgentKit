import type { ServerConfig } from "../config.ts";
import { redactSecrets } from "../config.ts";
import { readStoredProviderSettings, storedToCredentials } from "../utils/provider-settings.ts";
import { ensureWebhookSigningSecret, readWebhookSettings } from "../utils/webhook-endpoint.ts";

/**
 * 仅 webhook 模式且真实百炼网关时向云端登记回调并写入签名密钥。
 * stream 模式忽略 KIT_WEBHOOK_PUBLIC_URL；Mock 网关不发起端点管理请求。
 */
export async function prepareWebhookEndpoint(config: ServerConfig, env: NodeJS.ProcessEnv): Promise<void> {
	const savedWebhook = readWebhookSettings(config.dataDir);
	if (!config.webhookPublicUrl && savedWebhook.status !== "error" && savedWebhook.publicUrl) {
		console.error("[kit-server] 数据目录里的回调地址已忽略，请改用 KIT_WEBHOOK_PUBLIC_URL");
	}
	if (config.sessionMessageSyncMode === "stream" && env.KIT_WEBHOOK_PUBLIC_URL?.trim()) {
		console.error(
			"[kit-server] 当前是 stream 模式，已忽略 KIT_WEBHOOK_PUBLIC_URL。公网回调请设置 KIT_SESSION_MESSAGE_SYNC_MODE=webhook",
		);
	}
	const webhookPublicUrl = config.webhookPublicUrl;
	if (config.sessionMessageSyncMode !== "webhook" || !webhookPublicUrl || config.webhookSigningSecret) return;
	const storedProvider = readStoredProviderSettings(config.dataDir);
	const effectiveCredentials = storedProvider
		? storedToCredentials(storedProvider)
		: config.resolvedGateway === "sdk"
			? config.bailian
			: undefined;
	if (!effectiveCredentials) {
		console.error("[kit-server] Mock 网关或缺少百炼凭据，不登记百炼 Webhook 端点");
		return;
	}
	try {
		config.webhookSigningSecret = await ensureWebhookSigningSecret({
			dataDir: config.dataDir,
			publicUrl: webhookPublicUrl,
			credentials: effectiveCredentials,
		});
		config.webhookPublicUrl = webhookPublicUrl;
		config.sessionMessageSync = true;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error("[kit-server] 终态回调未启用", redactSecrets(message));
	}
}
