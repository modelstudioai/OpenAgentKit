import { z } from "zod";
import type { DeviceAgent, DeviceScope } from "./contract.js";

export const DeviceAgentSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/) satisfies z.ZodType<DeviceAgent>;
const deviceName = /^[\p{Script=Han}A-Za-z0-9 _.-]+$/u;
export const DeviceNameSchema = z
	.string()
	.min(1)
	.max(64)
	.refine((s) => deviceName.test(s) && s.trim() === s && s !== "." && s !== "..")
	// OpenAPI 的 pattern 只接受表达式正文。生成器会把带标志的正则序列化为尾随 /u。
	.meta({ pattern: deviceName.source });
const distinct = (agents: string[]) => new Set(agents).size === agents.length;
export const DeviceReadySchema = z.array(DeviceAgentSchema).max(32).refine(distinct);
export const DeviceScopeSchema = z
	.strictObject({
		name: DeviceNameSchema,
		project: DeviceNameSchema,
		agents: z.array(DeviceAgentSchema).min(1).max(32).refine(distinct),
		defaultAgent: DeviceAgentSchema,
		write: z.boolean(),
		autoWrite: z.literal(true).optional(),
	})
	.refine(
		(scope) => scope.agents.includes(scope.defaultAgent) && (!scope.autoWrite || scope.write),
	) satisfies z.ZodType<DeviceScope>;

export const DeviceSecretSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const DeviceRefSchema = z.strictObject({ jobId: z.uuid(), lease: DeviceSecretSchema });
