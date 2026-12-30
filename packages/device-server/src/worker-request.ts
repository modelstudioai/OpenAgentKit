import { z } from "zod";
import type { DeviceDispatchService } from "./dispatch.js";
import { DeviceError } from "./errors.js";
import { DeviceReadySchema, DeviceRefSchema, DeviceSecretSchema } from "./schemas.js";

const pair = z.strictObject({ code: DeviceSecretSchema });
/** 设备心跳只能报告就绪状态和收紧本机权限，调用方身份来自宿主验证的设备令牌。 */
export const DeviceHeartbeatSchema = z.strictObject({
	ready: DeviceReadySchema,
	readOnly: z.boolean().optional(),
	ref: DeviceRefSchema.optional(),
	lookup: z.boolean().optional(),
	match: z.strictObject({ id: z.uuid(), found: z.boolean() }).optional(),
});
/** 设备只能声明本次领单能力，待批准的作业 ID 由受信宿主单独确定。 */
export const DeviceClaimSchema = z.strictObject({
	waitMs: z.number().int().min(0).max(15000).optional(),
	supportsResume: z.boolean().optional(),
	supportsPlanning: z.boolean().optional(),
	autoWrite: z.literal(true).optional(),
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
			return service.heartbeat(token, parse(DeviceHeartbeatSchema, body));
		case "claim":
			return service.claim(token, parse(DeviceClaimSchema, body), signal);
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

/** 由独立宿主显式接入。设备身份只来自服务端，应用自行校验输入和操作范围。
 * 慢查询返回前再次核验授权，不将已撤销设备的响应交给调用者。 */
export async function dispatchDeviceExchange<T>(
	service: DeviceDispatchService,
	token: string,
	body: unknown,
	handle: (device: Readonly<{ owner: string; deviceId: string }>, input: unknown) => Promise<T>,
) {
	if (!DeviceSecretSchema.safeParse(token).success) throw new DeviceError("unauthorized", "需要设备授权");
	const envelope = parse(z.strictObject({ input: z.unknown() }), body);
	const who = await service.applicationDevice(token);
	const result = await handle(who, envelope.input);
	await service.applicationDevice(token);
	return result;
}
