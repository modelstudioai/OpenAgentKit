import { isDeviceAgent } from "../agent.js";
import type { DeviceAssignment, DeviceResult, DeviceScope } from "../protocol.js";

export type { DeviceAgent, DeviceAssignment, DeviceRef, DeviceResult, DeviceScope } from "../protocol.js";
export interface Identity {
	deviceId: string;
	token: string;
	scope: DeviceScope;
}
export type Driver = (
	job: Readonly<DeviceAssignment>,
	context: { workspace: string; signal: AbortSignal },
) => Promise<DeviceResult>;

export class WorkerError extends Error {
	constructor(
		public readonly kind: string,
		public readonly status?: number,
		public readonly networkCode?: string,
	) {
		super(kind);
	}
}

export function ensure(value: unknown, kind: string): asserts value {
	if (!value) throw new WorkerError(kind);
}

export const text = (value: unknown, max = 512): value is string =>
	typeof value === "string" && value.length > 0 && value.length <= max && !/[\r\n\0]/.test(value);

export function identity(value: unknown): asserts value is Identity {
	const info = value as Identity;
	ensure(text(info?.deviceId) && text(info.token, 4096) && !/\s/.test(info.token), "invalid_device");
	const scope = info.scope;
	ensure(
		text(scope?.project) &&
			text(scope.name) &&
			typeof scope.write === "boolean" &&
			(scope.autoWrite === undefined || (scope.autoWrite === true && scope.write)) &&
			Array.isArray(scope.agents) &&
			scope.agents.includes(scope.defaultAgent) &&
			new Set(scope.agents).size === scope.agents.length &&
			scope.agents.every(isDeviceAgent),
		"invalid_scope",
	);
}

export function workerOrigin(url: string) {
	const value = new URL(url);
	const local = ["127.0.0.1", "[::1]", "localhost"].includes(value.hostname);
	ensure(
		!value.username &&
			!value.password &&
			!value.search &&
			!value.hash &&
			(value.pathname === "/" || value.pathname === "/api/kit/device-worker") &&
			(value.protocol === "https:" || (local && value.protocol === "http:")),
		"invalid_origin",
	);
	ensure(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0", "tls_verification_required");
	return value.origin;
}

type Endpoint = "exchange" | "pair" | "heartbeat" | "claim" | "reject" | "ack" | "start" | "result";
export async function post(origin: string, endpoint: Endpoint, body: unknown, signal: AbortSignal, token?: string) {
	ensure((endpoint === "pair") === !token, "invalid_device");
	try {
		const response = await fetch(`${origin}/api/kit/device-worker/${endpoint}`, {
			method: "POST",
			redirect: "error",
			headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
			body: JSON.stringify(body),
			signal: AbortSignal.any([
				signal,
				AbortSignal.timeout(endpoint === "claim" ? 25000 : endpoint === "exchange" ? 55000 : 10000),
			]),
		});
		if (!response.ok) {
			await response.body?.cancel();
			throw new WorkerError("request_rejected", response.status);
		}
		const value = (await response.json()) as { data?: unknown };
		ensure(value && Object.hasOwn(value, "data"), "invalid_reply");
		return value.data;
	} catch (error) {
		if (error instanceof WorkerError) throw error;
		const reason = error instanceof Error ? (error.cause as { code?: unknown })?.code : undefined;
		const networkCode =
			typeof reason === "string" &&
			[
				"EBADF",
				"EACCES",
				"EPERM",
				"EHOSTUNREACH",
				"ENETUNREACH",
				"ETIMEDOUT",
				"ECONNREFUSED",
				"ECONNRESET",
				"CERT_HAS_EXPIRED",
				"DEPTH_ZERO_SELF_SIGNED_CERT",
				"UNABLE_TO_VERIFY_LEAF_SIGNATURE",
				"ERR_TLS_CERT_ALTNAME_INVALID",
			].includes(reason)
				? reason
				: undefined;
		throw new WorkerError("connection_lost", undefined, networkCode);
	}
}
