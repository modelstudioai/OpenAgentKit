import { realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { LocalToolFailure } from "../local-result.js";
import type { JsonObject, LocalToolDefinition, ToolInvocation } from "../types.js";
import { relativeToRoot } from "./core/filesystem.js";
import {
	type BashApprovalRequest,
	type BashJobs,
	bindLocalReadWorkspace,
	createBashJobs,
	createLocalFileTools,
	workspaceBashAvailable,
} from "./tools/index.js";

export interface NodeLocalToolsOptions {
	sessionId: string;
	/** 用户明确选择的本机目录。 */
	root: string;
	/** 允许文件工具写入的绝对路径，均须位于 root 内。 */
	writableRoots?: readonly string[];
	/** 单独授权工作区内的 Shell 与后台作业，要求宿主支持工作区隔离。 */
	bash?: boolean;
}

function previewShell(root: string, jobs: BashJobs, input: JsonObject) {
	if (input.action === "stop") {
		const job = jobs.list().find(({ job_id }) => job_id === input.job_id);
		return job && { command: job.command, cwd: job.cwd };
	}
	if (typeof input.command !== "string" || (input.cwd !== undefined && typeof input.cwd !== "string")) return;
	return { command: input.command, cwd: resolve(root, input.cwd ?? ".") };
}

/** 只接受中心在同一受信连接上为本次调用下发的页面批准，并以执行器最终解析的参数再核对一次。 */
function approvedShell(
	root: string,
	jobs: BashJobs,
	invocation: ToolInvocation,
	input: JsonObject,
	request: BashApprovalRequest,
	signal: AbortSignal,
) {
	if (
		signal.aborted ||
		invocation.replay ||
		invocation.approved !== true ||
		!invocation.grantId ||
		!invocation.expiresAt ||
		!(Date.parse(invocation.expiresAt) > Date.now()) ||
		invocation.arguments !== input ||
		request.workspace_root !== root ||
		request.executable !== "/bin/bash"
	)
		return false;
	const preview = previewShell(root, jobs, input);
	if (!preview || preview.command !== request.command || preview.cwd !== request.cwd) return false;
	if (input.action === "stop") return request.action === "stop" && input.job_id === request.job_id;
	if (input.action === "start" || input.run_in_background === true)
		return request.action === "start" && input.port === request.port;
	return !request.action && request.timeout_ms === (input.timeout_ms ?? 30_000);
}

export async function nodeLocalTools(options: NodeLocalToolsOptions) {
	const { sessionId } = options;
	if (!isAbsolute(options.root) || options.root.includes("\0")) throw new LocalToolFailure("invalid_arguments");
	const configured = resolve(options.root);
	const root = await realpath(configured);
	const writableRoots = options.writableRoots?.map((directory) => {
		if (!isAbsolute(directory) || directory.includes("\0")) throw new LocalToolFailure("invalid_arguments");
		const requested = resolve(directory);
		const withinRoot = relativeToRoot(configured, requested) ?? relativeToRoot(root, requested);
		if (!withinRoot) throw new LocalToolFailure("out_of_scope");
		return resolve(root, withinRoot);
	});
	const boundRoot = await bindLocalReadWorkspace(root, { kind: "directory", path: "." });
	const jobs = options.bash === true && workspaceBashAvailable() ? createBashJobs() : undefined;
	// Bind the approval to this call, even when several invocations run concurrently.
	const factory = (invocation?: ToolInvocation, input?: JsonObject) =>
		createLocalFileTools({
			root,
			boundRoot,
			writableRoots,
			bash: jobs && {
				isolation: "workspace",
				jobs,
				confirm: (request, signal) =>
					!!invocation && !!input && approvedShell(root, jobs, invocation, input, request, signal),
			},
		});
	const files = factory();
	const definitions: LocalToolDefinition[] = files.definitions.map(({ name, parameters, description }) => ({
		name: `local_${name}`,
		description,
		inputSchema: { ...parameters, type: "object" },
		...(name === "bash" && jobs ? { preview: (input: JsonObject) => previewShell(root, jobs, input) } : {}),
		async execute(input, { invocation, signal }) {
			if (!invocation || invocation.sessionId !== sessionId || invocation.name !== `local_${name}`) {
				throw new LocalToolFailure("permission_denied");
			}
			const runtime = name === "bash" ? factory(invocation, input) : files;
			const result = await runtime.execute({ name, arguments: input, signal });
			if (!result.ok) throw new LocalToolFailure(result.error.code, result.error.reason, result.error.message);
			return result.data;
		},
	}));
	return { root, definitions, close: () => jobs?.close() ?? Promise.resolve() };
}
