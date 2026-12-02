import { errorCode, failure, ToolError } from "../../file-tools/errors.js";
import type { FileMatches, FilePage, FileRead, FileToolName, FileWrite } from "../../file-tools/types.js";
import { normalizeRoots } from "../core/filesystem.js";
import { bindTool, type Tool } from "../core/tool.js";
import type { LocalReadWorkspace, ToolContext, ToolDefinition, ToolResult, WorkspacePath } from "../core/types.js";
import { runWorker } from "../core/worker.js";
import { inspectWorkspace } from "../core/workspace.js";
import type { SearchRequest } from "../search-worker.js";
import { createBashTool } from "./bash/index.js";
import type { BashOptions, BashResult, LocalBashJob, LocalBashJobLogs } from "./bash/types.js";
import { editTool } from "./edit/index.js";
import { globTool } from "./glob/index.js";
import { grepTool } from "./grep/index.js";
import { readTool, runLegacyRead } from "./read/index.js";
import { writeTool } from "./write/index.js";

export type { LocalFileToolErrorCode, LocalFileToolFailure } from "../../file-tools/errors.js";
export type { FileMatches, FilePage, FileRead, FileWrite } from "../../file-tools/types.js";
export type { LocalReadWorkspace } from "../core/types.js";
export { workspaceBashAvailable } from "./bash/isolation.js";
export { createBashJobs } from "./bash/jobs.js";
export type {
	BashApprovalRequest,
	BashJobs,
	BashOptions,
	BashResult,
	LocalBashJob,
	LocalBashJobLogs,
} from "./bash/types.js";

/** 宿主在选取时核验授权、类型和目录身份，执行时会再次核对绑定。 */
export async function bindLocalReadWorkspace(root: string, selection: WorkspacePath): Promise<LocalReadWorkspace> {
	return (await inspectWorkspace(root, selection)).bound;
}

export interface LocalFileToolOptions {
	/** 可选，固定用户选定的根目录身份，目录替换后拒绝后续操作。 */
	boundRoot?: LocalReadWorkspace;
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
const searchEntry = new URL("./search-worker.js", import.meta.url);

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

export type LocalFileToolName = FileToolName | "bash";
export type LocalFileToolDefinition = ToolDefinition<LocalFileToolName>;

const handlers = new Map<string, (args: unknown, context: ToolContext) => Promise<ToolData>>();
for (const { definition, execute } of registeredTools) handlers.set(definition.name, execute);
handlers.set("read_local_file", runLegacyRead);

function grantedWorkspace(bound?: LocalReadWorkspace, selected?: LocalReadWorkspace) {
	if (
		bound &&
		selected &&
		(bound.scopeId !== selected.scopeId || bound.kind !== selected.kind || bound.path !== selected.path)
	) {
		throw new ToolError("out_of_scope");
	}
	return bound ?? selected;
}

export function createLocalFileTools(options: LocalFileToolOptions) {
	const { root, writableRoots } = normalizeRoots(options.root, options.writableRoots);
	const boundRoot = options.boundRoot && Object.freeze({ ...options.boundRoot });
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
			const selection = grantedWorkspace(boundRoot, workspace);
			const run = name === "bash" ? bash?.execute : handlers.get(name);
			if (!run) return failure(name === "bash" ? "permission_denied" : "unknown_tool");
			return {
				ok: true,
				data: await run(args, { root, writableRoots, boundRoot, workspace: selection, signal }),
			};
		} catch (error) {
			if (signal.aborted) return failure("cancelled");
			return failure(errorCode(error), error instanceof ToolError ? error.reason : undefined);
		}
	}

	return { definitions, execute };
}
