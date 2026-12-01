import { errorCode, failure, ToolError } from "./core/errors.ts";
import { normalizeRoots } from "./core/filesystem.ts";
import type { FilePage } from "./core/list-files.ts";
import { bindTool, type Tool, type ToolContext, type ToolDefinition, type ToolResult } from "./core/tool.ts";
import { runWorker } from "./core/worker.ts";
import type { LocalReadWorkspace } from "./core/workspace.ts";
import type { SearchRequest } from "./search-worker.ts";
import { type BashOptions, createBashTool } from "./tools/bash/index.ts";
import type { LocalBashJob, LocalBashJobLogs } from "./tools/bash/jobs.ts";
import type { BashResult } from "./tools/bash/process.ts";
import { editTool } from "./tools/edit/index.ts";
import { globTool } from "./tools/glob/index.ts";
import { type FileMatches, grepTool } from "./tools/grep/index.ts";
import { type FileRead, readTool, runLegacyRead } from "./tools/read/index.ts";
import { type FileWrite, writeTool } from "./tools/write/index.ts";

export type { LocalFileToolErrorCode, LocalFileToolFailure } from "./core/errors.ts";
export type { FilePage } from "./core/list-files.ts";
export { bindLocalReadWorkspace, type LocalReadWorkspace } from "./core/workspace.ts";
export type { BashApprovalRequest, BashOptions } from "./tools/bash/index.ts";
export { workspaceBashAvailable } from "./tools/bash/isolation.ts";
export { type BashJobs, createBashJobs, type LocalBashJob, type LocalBashJobLogs } from "./tools/bash/jobs.ts";
export type { BashResult } from "./tools/bash/process.ts";
export type { FileMatches } from "./tools/grep/index.ts";
export type { FileRead } from "./tools/read/index.ts";
export type { FileWrite } from "./tools/write/index.ts";

export interface LocalFileToolOptions {
	root: string;
	writableRoots?: readonly string[];
	bash?: BashOptions;
}

export interface LocalFileToolCall {
	/** 宿主给本次只读调用指定的工作区。 */
	workspace?: LocalReadWorkspace;
	name: string;
	arguments: unknown;
	signal?: AbortSignal;
}

type ToolData =
	| FilePage
	| FileMatches
	| FileRead
	| FileWrite
	| BashResult
	| LocalBashJob
	| LocalBashJobLogs
	| { jobs: LocalBashJob[] }
	| string;
export type LocalFileToolResult = ToolResult<ToolData>;

const searchTimeoutMs = 5_000;
const neverAborted = new AbortController().signal;
// Node 测试直接加载 TypeScript，部署产物加载同目录构建好的 Worker。
const searchEntry = new URL(
	import.meta.url.endsWith(".ts") ? "./search-worker.ts" : "./search-worker.js",
	import.meta.url,
);

function bindSearchTool<Name extends SearchRequest["name"], Input, Output>(tool: Tool<Name, Input, Output>) {
	return bindTool(tool, (args, { root, workspace, signal }) =>
		runWorker<Output>(
			searchEntry,
			{ root, workspace, request: { name: tool.definition.name, args } },
			signal,
			searchTimeoutMs,
		),
	);
}

const readOnlyTools = [bindSearchTool(globTool), bindSearchTool(grepTool), bindTool(readTool)];
const registeredTools = [...readOnlyTools, bindTool(writeTool), bindTool(editTool)];

export type LocalFileToolName = (typeof registeredTools)[number]["definition"]["name"] | "bash";
export type LocalFileToolDefinition = ToolDefinition<LocalFileToolName>;

const handlers = new Map<string, (args: unknown, context: ToolContext) => Promise<ToolData>>();
for (const { definition, execute } of registeredTools) handlers.set(definition.name, execute);
handlers.set("read_local_file", runLegacyRead);

export function createLocalFileTools(options: LocalFileToolOptions) {
	const { root, writableRoots } = normalizeRoots(options.root, options.writableRoots);
	const bash = options.bash && createBashTool(options.bash);
	const files = writableRoots.length ? registeredTools : readOnlyTools;
	const definitions: readonly LocalFileToolDefinition[] = (bash ? [...files, bash] : files).map(
		({ definition }) => definition,
	);

	async function execute({
		name,
		arguments: args,
		workspace,
		signal = neverAborted,
	}: LocalFileToolCall): Promise<LocalFileToolResult> {
		try {
			signal.throwIfAborted();
			const run = name === "bash" ? bash?.execute : handlers.get(name);
			if (!run) return failure(name === "bash" ? "permission_denied" : "unknown_tool");
			return { ok: true, data: await run(args, { root, writableRoots, workspace, signal }) };
		} catch (error) {
			if (signal.aborted) return failure("cancelled");
			return failure(errorCode(error), error instanceof ToolError ? error.reason : undefined);
		}
	}

	return { definitions, execute };
}
