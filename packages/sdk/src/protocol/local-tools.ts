import { z } from "zod";

const name = z
	.string()
	.regex(/^kit_local_[a-zA-Z0-9_-]+$/)
	.max(64);
const record = z.record(z.string(), z.unknown());

/** 只有 Function 声明可进入会话配置。宿主路径、进程参数和认证配置不属于声明。 */
export const LocalToolDefinitionSchema = z.strictObject({
	type: z.literal("function"),
	name,
	description: z.string().min(1),
	parameters: record,
});
export type LocalToolDefinition = z.infer<typeof LocalToolDefinitionSchema>;

/** Kit 发布新 Agent 时附加的固定声明，不携带任何本机配置或授权。 */
export function kitLocalFunctions(): LocalToolDefinition[] {
	return [
		{
			type: "function",
			name: "kit_local_catalog",
			description:
				"仅在用户明确要求操作其本机资源时，先调用此函数获取当前会话授权的工具和参数 Schema。普通云端任务不要调用。没有所需工具时请用户连接并勾选。",
			parameters: { type: "object", properties: {}, required: [] },
		},
		{
			type: "function",
			name: "kit_local_call",
			description:
				"仅在用户明确要求操作本机时，按 kit_local_catalog 返回的清单调用。name 为工具名，arguments 为参数对象。用户拒绝、超时或结果未知时停止，不重复执行。",
			parameters: {
				type: "object",
				properties: { name: { type: "string" }, arguments: { type: "object" } },
				required: ["name", "arguments"],
			},
		},
	];
}

// 按固定 Schema 的深度比较，允许 Provider 重排对象键，不放行额外字段。
function matchesParameters(value: unknown, expected: unknown): boolean {
	if (!expected || typeof expected !== "object") return value === expected;
	if (!value || typeof value !== "object" || Array.isArray(value) !== Array.isArray(expected)) return false;
	return (
		Object.keys(value).length === Object.keys(expected).length &&
		Object.entries(expected).every(
			([key, child]) => Object.hasOwn(value, key) && matchesParameters((value as Record<string, unknown>)[key], child),
		)
	);
}

/** 仅接受完整的一对受管入口，拒绝缺项、重名和同名异构的自定义 Function。 */
export function isKitLocalToolPair(tools: readonly unknown[]): boolean {
	if (tools.length !== 2) return false;
	const pair = tools.map((tool) => LocalToolDefinitionSchema.safeParse(tool).data);
	return kitLocalFunctions().every((expected) =>
		pair.some((tool) => tool?.name === expected.name && matchesParameters(tool.parameters, expected.parameters)),
	);
}

const identity = {
	request_event_id: z.string().min(1),
	call_id: z.string().min(1),
	session_thread_id: z.string().min(1).optional(),
};
export const LocalToolCallSchema = z.strictObject({ ...identity, name, arguments: record });
export type LocalToolCall = z.infer<typeof LocalToolCallSchema>;

export const LocalToolUpdateSchema = z.strictObject({ tools: z.array(LocalToolDefinitionSchema) });
export type LocalToolUpdate = z.infer<typeof LocalToolUpdateSchema>;
export const LocalToolStateSchema = LocalToolUpdateSchema.extend({
	pending: z.array(LocalToolCallSchema),
	mode: z.literal("preset").optional(),
});
export type LocalToolState = z.infer<typeof LocalToolStateSchema>;

export const LocalToolOutputSchema = z.strictObject({
	...identity,
	output: z.string().max(131072),
	is_error: z.boolean(),
});
export type LocalToolOutput = z.infer<typeof LocalToolOutputSchema>;
