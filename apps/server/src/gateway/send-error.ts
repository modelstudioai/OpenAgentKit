import { ApiError } from "@openagentpack/sdk";
import { GatewaySendRejectedError, isSendRejection } from "./send-rejection.ts";

export { GatewaySendRejectedError } from "./send-rejection.ts";

export async function withSendRejection<T>(send: () => Promise<T>): Promise<T> {
	try {
		return await send();
	} catch (error) {
		if (error instanceof ApiError && isSendRejection(error.statusCode))
			throw new GatewaySendRejectedError(error.statusCode);
		throw error;
	}
}
