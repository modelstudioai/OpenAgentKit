import { z } from "zod";
import type { DeviceDispatchService } from "./dispatch.js";
import { DeviceError } from "./errors.js";
import { DeviceReadySchema, DeviceRefSchema, DeviceSecretSchema } from "./schemas.js";

const pair = z.strictObject({ code: DeviceSecretSchema });
const heartbeat = z.strictObject({
	ready: DeviceReadySchema,
	ref: DeviceRefSchema.optional(),
	lookup: z.boolean().optional(),
	match: z.strictObject({ id: z.uuid(), found: z.boolean() }).optional(),
});
const claim = z.strictObject({
	waitMs: z.number().int().min(0).max(15000).optional(),
	supportsResume: z.boolean().optional(),
	supportsPlanning: z.boolean().optional(),
});
const reject = DeviceRefSchema.extend({ reason: z.enum(["invalid_target", "read_only"]) });
const result = DeviceRefSchema.extend({
	status: z.enum(["done", "failed", "cancelled", "unknown"]),
	text: z.string().min(1).max(24000),
});

function parse<S extends z.ZodType>(schema: S, input: unknown) {
	const value = schema.safeParse(input);
	if (!value.success) throw new DeviceError("invalid_request", "设备请求格式有误");
	return value.data;
}

/**
 * 独立宿主公开的设备端操作白名单。宿主负责 HTTPS、请求大小、断线信号和错误映射。
 * 只有首次配对可省略令牌。审批、邀请、取消和成员操作始终由宿主在设备接口外发起。
 */
export async function dispatchWorkerRequest(
	service: DeviceDispatchService,
	action: string,
	token: string,
	body: unknown,
	signal?: AbortSignal,
) {
	if (action === "pair" && !token) return service.pair(parse(pair, body));
	if (!DeviceSecretSchema.safeParse(token).success) throw new DeviceError("unauthorized", "需要设备授权");
	switch (action) {
		case "heartbeat":
			return service.heartbeat(token, parse(heartbeat, body));
		case "claim":
			return service.claim(token, parse(claim, body), signal);
		case "ack":
			return service.ack(token, parse(DeviceRefSchema, body));
		case "start":
			return service.start(token, parse(DeviceRefSchema, body));
		case "reject":
			return service.reject(token, parse(reject, body));
		case "result":
			return service.result(token, parse(result, body));
		default:
			throw new DeviceError("not_found", "不支持该设备操作");
	}
}
