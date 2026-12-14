import { z } from "zod";
import { eventDataOf, type SessionEvent } from "./events.ts";

export const McpAppToolNameSchema = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);
const McpArgumentsSchema = z.record(z.string(), z.unknown());

export const McpAppToolInputSchema = z.object({
	name: McpAppToolNameSchema,
	arguments: McpArgumentsSchema.optional(),
});
export type McpAppToolInput = z.infer<typeof McpAppToolInputSchema>;

export const McpAppToolResultSchema = z.object({
	content: z.array(z.unknown()),
	structuredContent: McpArgumentsSchema.optional(),
	isError: z.boolean().optional(),
});
export type McpAppToolResult = z.infer<typeof McpAppToolResultSchema>;

export const McpAppResourceSchema = z.object({
	uri: z.string().startsWith("ui://"),
	html: z.string(),
	input: McpArgumentsSchema,
	result: McpAppToolResultSchema,
	kind: z.literal("training").optional(),
});
export type McpAppResource = z.infer<typeof McpAppResourceSchema>;

/** 百炼的 mcp_call 与 mcp_call_output 共用 call_id；输出可能只在 metadata.tools 中附服务身份。 */
export function mcpToolCallOf(event: SessionEvent) {
	if (event.type !== "mcp_call" && event.type !== "mcp_call_output") return undefined;
	const data = eventDataOf(event);
	const callId = data?.call_id ?? event.metadata?.call_id;
	const name = data?.name ?? event.metadata?.tool_name;
	if (typeof name !== "string" || typeof callId !== "string" || !callId) return undefined;
	const tools = event.metadata?.tools as
		| Record<string, { server_label?: unknown; original_name?: unknown }>
		| undefined;
	const label = data?.server_label ?? tools?.[name]?.server_label;
	const originalName = tools?.[name]?.original_name;
	return {
		callId,
		name: typeof originalName === "string" ? originalName : name,
		serverId: typeof label === "string" ? label : undefined,
		data,
	};
}
