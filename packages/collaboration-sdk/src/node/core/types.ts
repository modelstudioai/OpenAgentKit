import type { LocalFileToolFailure } from "../../file-tools/errors.js";

export type WorkspacePath = { kind: "file" | "directory"; path: string };
export type LocalReadWorkspace = WorkspacePath & { scopeId: string };

export type ToolContext = {
	workspace?: LocalReadWorkspace;
	boundRoot?: LocalReadWorkspace;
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
