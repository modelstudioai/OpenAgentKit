import { KitError } from "@openagentkit/sdk/protocol";

// Timeout, unknown status and 5xx leave acceptance uncertain.
const rejectedStatuses = new Set([400, 401, 403, 404, 405, 409, 410, 413, 415, 422, 429]);

export function isSendRejection(status: number): boolean {
	return rejectedStatuses.has(status);
}

export class GatewaySendRejectedError extends KitError {
	constructor(status: number, message = "Provider 已拒绝本次请求，请检查请求或稍后重试") {
		super("provider_error", message, {
			retryable: status === 409 || status === 429,
			details: { request_rejected: true, provider_status: status },
		});
	}
}
