import { z } from "zod";
import { type LocalFileToolFailure, ToolError } from "./errors.ts";

import type { LocalReadWorkspace } from "./workspace.ts";

export type ToolContext = {
	workspace?: LocalReadWorkspace;
	root: string;
	writableRoots: readonly string[];
	signal: AbortSignal;
};
export type ToolResult<Output> = LocalFileToolFailure | { ok: true; data: Output };

export interface ToolDefinition<Name extends string> {
	name: Name;
	description: string;
	parameters: Readonly<Record<string, unknown>>;
}

export interface Tool<Name extends string, Input, Output> {
	definition: ToolDefinition<Name>;
	parse(args: unknown): Input;
	run(args: Input, context: ToolContext): Promise<Output>;
}

export function parseArguments<Input>(schema: z.ZodType<Input>, args: unknown) {
	const parsed = schema.safeParse(args);
	if (!parsed.success) throw new ToolError("invalid_arguments");
	return parsed.data;
}

export function defineTool<Name extends string, Input, Output>(
	name: Name,
	description: string,
	schema: z.ZodType<Input>,
	run: Tool<Name, Input, Output>["run"],
): Tool<Name, Input, Output> {
	const { $schema: _schema, ...parameters } = z.toJSONSchema(schema, { target: "draft-7" });
	return { definition: { name, description, parameters }, parse: (args) => parseArguments(schema, args), run };
}

export function bindTool<Name extends string, Input, Output>(tool: Tool<Name, Input, Output>, run = tool.run) {
	return {
		definition: tool.definition,
		execute: (args: unknown, context: ToolContext) => run(tool.parse(args), context),
	};
}
