import { z } from "zod";
import { directLocalDefinitions } from "./direct-local-tools.ts";
import { WriteTargetSchema } from "./write-target.ts";

export { isDirectLocalTool, isLocalExtension, isLocalReadTool } from "./direct-local-tools.ts";

const name = z
	.string()
	.regex(/^kit_local_[a-zA-Z0-9_-]+$/)
	.max(64);
const record = z.record(z.string(), z.unknown());

/** 发布入口和本机授权清单只包含 Function 声明，不包含宿主路径、启动参数或认证配置。 */
export const LocalToolDefinitionSchema = z.strictObject({
	type: z.literal("function"),
	name,
	description: z.string().min(1),
	parameters: record,
});
export type LocalToolDefinition = z.infer<typeof LocalToolDefinitionSchema>;

/** 只有 MCP 和 Skill 通过这两个入口发现和执行。旧版声明仅用于识别可迁移的模板。 */
function extensionFunctions(): LocalToolDefinition[] {
	return [
		{
			type: "function",
			name: "kit_local_catalog",
			description:
				"查询本轮授权的本机 MCP 和 Skill，返回来源、名称与参数，不读取规则或执行业务操作。业务查询或项目规则即使未点名工具也可先查。文件和终端直接调用独立函数。",
			parameters: { type: "object", properties: {}, required: [] },
		},
		{
			type: "function",
			name: "kit_local_call",
			description:
				"仅用于本机 MCP 和 Skill。从当前授权清单精确复制 name 并按参数结构传入 arguments。缺少清单先查 kit_local_catalog，同名来源不明先询问。不得转发文件、终端或嵌套调用。拒绝、超时或结果未知时停止。",
			parameters: {
				type: "object",
				properties: { name: { type: "string" }, arguments: { type: "object" } },
				required: ["name", "arguments"],
			},
		},
	];
}

/** 只发布声明；目录、设备与扩展授权仍取自当前页面。 */
export function kitLocalFunctions(): LocalToolDefinition[] {
	return [...extensionFunctions(), ...directLocalDefinitions()];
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

function matchesSet(tools: readonly unknown[], expected: LocalToolDefinition[], strict: boolean) {
	if (tools.length !== expected.length) return false;
	const actual = tools.map((tool) => LocalToolDefinitionSchema.safeParse(tool).data);
	return expected.every((want) =>
		actual.some(
			(item) =>
				item?.name === want.name &&
				(!strict || item.description === want.description) &&
				matchesParameters(item.parameters, want.parameters),
		),
	);
}

// 核对待办时复用内部只读模板，公开工厂仍返回独立对象。
const managedDeclarations = kitLocalFunctions();

/** 历史模板复制专用，不能作为运行授权。 */
export function isKitLocalToolPair(tools: readonly unknown[]) {
	return matchesSet(tools, extensionFunctions(), false);
}
export function isKitLocalToolSetShape(tools: readonly unknown[]) {
	return matchesSet(tools, managedDeclarations, false);
}
export function isKitLocalToolSet(tools: readonly unknown[]) {
	return matchesSet(tools, managedDeclarations, true);
}

const identity = {
	request_event_id: z.string().min(1),
	call_id: z.string().min(1),
	session_thread_id: z.string().min(1).optional(),
};
export const LocalToolCallSchema = z.strictObject({ ...identity, name, arguments: record });
export type LocalToolCall = z.infer<typeof LocalToolCallSchema>;

/** 会话只读核验完整受管声明及待办，授权清单由本机通过 kit_local_catalog 返回。 */
export const LocalToolStateSchema = z.strictObject({
	/** 本次读取可向 Kit 回填完整性证明。旧服务端未声明时保留原格式。 */
	read_proof_supported: z.literal(true).optional(),
	write_target: WriteTargetSchema.optional(),
	write_blocked: z.boolean().optional(),
	write_protection: z.enum(["approval", "read_only"]).optional(),
	pending: z.array(LocalToolCallSchema),
	mode: z.enum(["preset", "unsupported"]),
	/** 当前待办所属轮次的主会话用户消息 ID。 */
	turn_event_id: z.string().min(1).optional(),
	/** 每个具体请求产生前，已在同线程成功回填的清单身份。 */
	catalogs: z
		.array(
			z.strictObject({
				request_event_id: identity.request_event_id,
				catalog_request_event_id: identity.request_event_id,
				catalog_call_id: identity.call_id,
				session_thread_id: identity.session_thread_id,
			}),
		)
		.optional(),
});
export type LocalToolState = z.infer<typeof LocalToolStateSchema>;

export const LocalToolOutputSchema = z.strictObject({
	...identity,
	output: z.string().max(131072),
	is_error: z.boolean(),
	/** 仅供 Kit 核对完整原文，不进入 MA Function 输出。 */
	read_proof: z
		.strictObject({
			complete: z.literal(true),
			bytes: z
				.number()
				.int()
				.min(0)
				.max(24 * 1024),
		})
		.optional(),
});
export type LocalToolOutput = z.infer<typeof LocalToolOutputSchema>;
