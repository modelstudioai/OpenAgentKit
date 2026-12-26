import { DeviceAgentSchema, DeviceNameSchema } from "@openagentkit/device-server";
import { KitError } from "@openagentkit/sdk/protocol";
import { z } from "../../http/schemas.ts";
import { deviceErrors } from "./staff-schemas.ts";

export const empty = z.strictObject({});
export const timestamp = z.number().int().nonnegative();
export const agentTask = {
	agent: DeviceAgentSchema,
	project: DeviceNameSchema,
	objective: z.string().min(1).max(24000),
	path: z.string().min(1).max(2048).optional(),
	write: z.boolean(),
};

export function jsonBody<Schema extends z.ZodType>(schema: Schema) {
	return { required: true, content: { "application/json": { schema } } };
}

export function reply(description: string, schema: z.ZodType) {
	return { description, content: { "application/json": { schema: z.object({ data: schema }) } } };
}

export const errors = {
	...deviceErrors,
	413: { description: "请求过大" },
	429: { description: "请求频率超过上限" },
};

// 不回显邀请码、租约、工具参数或校验时遇到的未知字段。
export function invalidInput(): never {
	throw new KitError("invalid_request", "设备请求字段无效");
}

// 响应按 OpenAPI 所用字段白名单投影，避免持久层或服务新增字段随响应外传。
export function project<Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema> {
	const parsed = schema.safeParse(value);
	if (!parsed.success) throw new KitError("internal", "设备响应未通过校验");
	return parsed.data;
}
