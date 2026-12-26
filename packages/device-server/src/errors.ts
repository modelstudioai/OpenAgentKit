export type DeviceErrorCode =
	| "invalid_request"
	| "conflict"
	| "not_found"
	| "forbidden"
	| "unauthorized"
	| "request_pending";

export class DeviceError extends Error {
	override readonly name = "DeviceError";
	readonly retryable: boolean;
	constructor(
		readonly code: DeviceErrorCode,
		message: string,
		options: { retryable?: boolean } = {},
	) {
		super(message);
		this.retryable = options.retryable ?? false;
	}
}
