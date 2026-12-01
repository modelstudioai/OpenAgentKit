import { KitError } from "@openagentkit/sdk/protocol";
import { ApiError } from "@openagentpack/sdk";
import { logSystem } from "../../utils/system-log.ts";

// 只认可明确拒绝请求的状态；408、未知状态及 5xx 仍可能已经产生执行，不能解除幂等保护。
const rejectedStatuses = new Set([400, 401, 403, 404, 405, 409, 410, 413, 415, 422, 429]);

/** Gateway 已确认请求未受理；不保存或传播 Provider 响应正文、URL 与凭据。 */
export class GatewaySendRejectedError extends KitError {
	constructor(readonly providerStatus: number) {
		super("provider_error", "Provider 已拒绝本次请求，请检查请求或稍后重试", {
			retryable: providerStatus === 409 || providerStatus === 429,
			details: { request_rejected: true, provider_status: providerStatus },
		});
	}
}

/** 保留上游状态供系统日志使用；对外只返回既有的审批结果未知错误。 */
export class GatewayApprovalUncertainError extends KitError {
	readonly providerStatus?: number;

	constructor(error: unknown) {
		super("provider_error", "审批结果尚不确定，请先刷新查询；不会自动重发", { retryable: false });
		this.providerStatus = error instanceof ApiError ? error.statusCode : undefined;
	}
}

function providerHttpStatus(error: unknown) {
	if (error instanceof ApiError) return error.statusCode;
	if (error instanceof GatewaySendRejectedError || error instanceof GatewayApprovalUncertainError)
		return error.providerStatus;
}

/** 在实际发送的等待边界记录一次，等待超时后的上游迟到结果不再另报。 */
export async function observeProviderSend<T>(send: () => Promise<T>): Promise<T> {
	try {
		return await send();
	} catch (error) {
		const rejected = error instanceof GatewaySendRejectedError;
		logSystem(
			rejected ? "warn" : "error",
			{
				component: "provider",
				event: "provider.send.failed",
				message: rejected ? "Provider 已拒绝发送请求" : "Provider 发送结果未确认",
				plane: "runtime",
				outcome: rejected ? "rejected" : "unknown",
				error_code: error instanceof DOMException && error.name === "TimeoutError" ? "timeout" : "provider_error",
				provider_status: providerHttpStatus(error),
			},
			error,
		);
		throw error;
	}
}

export async function withSendRejection<T>(send: () => Promise<T>): Promise<T> {
	try {
		return await send();
	} catch (error) {
		if (error instanceof ApiError && rejectedStatuses.has(error.statusCode))
			throw new GatewaySendRejectedError(error.statusCode);
		throw error;
	}
}
