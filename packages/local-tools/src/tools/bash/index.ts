import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { filePath } from "../../core/arguments.ts";
import { ToolError } from "../../core/errors.ts";
import { checkedDirectory, openScope, sameEntry, scopedPath } from "../../core/filesystem.ts";
import { bindTool, defineTool } from "../../core/tool.ts";
import { withWorkspaceBash } from "./isolation.ts";
import { assertJobWorkspace, type BashJobs, startBashJob } from "./jobs.ts";
import { runForeground } from "./process.ts";

export interface BashApprovalRequest {
	readonly command: string;
	readonly cwd: string;
	readonly shell: "bash" | "pwsh";
	readonly executable: string;
	readonly timeout_ms?: number;
	readonly workspace_root?: string;
	readonly action?: "start" | "stop";
	readonly job_id?: string;
	readonly port?: number;
}

export interface BashOptions {
	/** 由宿主向用户展示本次请求，只有返回 true 才执行。 */
	confirm(request: BashApprovalRequest, signal: AbortSignal): boolean | Promise<boolean>;
	/** 宿主安装的 Bash 或 PowerShell 7 的绝对路径。 */
	executable?: string;
	/** 在受支持的宿主上将命令及子进程限制在本次选定的项目目录。 */
	isolation?: "workspace";
	/** 同一会话、成员及工作区选择持有一个任务表；关闭时回收其进程。 */
	jobs?: BashJobs;
}

const argsSchema = z.strictObject({
	command: z
		.string()
		.min(1)
		.max(16_384)
		.refine((value) => value.trim().length > 0 && !value.includes("\0"))
		.describe("交给本机 Shell 执行的完整命令"),
	cwd: filePath.optional().describe("工作区内的起始目录，默认使用工作区根目录"),
	timeout_ms: z.int().min(1).max(120_000).optional().describe("命令执行时限，默认 30000 毫秒"),
});

const actions = z.enum(["start", "list", "logs", "stop"]);
const port = z.int().min(1).max(65535);
const jobId = z.uuid();
const managedArgs = z.strictObject({
	...argsSchema.partial().shape,
	action: actions.optional().describe("start 启动后台任务，list 列出任务，logs 读取日志，stop 停止任务"),
	run_in_background: z.boolean().optional().describe("true 等同于 action=start；前台执行时省略"),
	port: port.optional().describe("后台项目预期的回环 TCP 监听端口"),
	job_id: jobId.optional().describe("logs、stop 使用的后台任务 ID"),
});
type BashArgs = z.infer<typeof managedArgs>;

function validAction(args: BashArgs) {
	if (args.action === "logs" || args.action === "stop" || args.action === "list")
		return (
			(args.action === "list" ? args.job_id === undefined : args.job_id !== undefined) &&
			args.command === undefined &&
			args.cwd === undefined &&
			args.port === undefined &&
			args.timeout_ms === undefined &&
			args.run_in_background === undefined
		);
	const background = args.action === "start" || args.run_in_background === true;
	return (
		args.command !== undefined &&
		args.job_id === undefined &&
		(background ? args.timeout_ms === undefined && args.run_in_background !== false : args.port === undefined)
	);
}

// 不把宿主的 Provider 凭据和 Shell 启动脚本环境变量自动传给子进程。
function shellEnvironment() {
	const env: NodeJS.ProcessEnv = {};
	for (const key of [
		"PATH",
		"HOME",
		"USER",
		"LOGNAME",
		"LANG",
		"LC_ALL",
		"LC_CTYPE",
		"TERM",
		"TMPDIR",
		"TMP",
		"TEMP",
		"SystemRoot",
		"WINDIR",
		"ComSpec",
		"PATHEXT",
		"ProgramFiles",
		"ProgramFiles(x86)",
		"USERPROFILE",
		"LOCALAPPDATA",
		"APPDATA",
		"HOMEDRIVE",
		"HOMEPATH",
	]) {
		const value = process.env[key];
		if (value !== undefined) env[key] = value;
	}
	return env;
}

async function requireApproval(confirm: BashOptions["confirm"], request: BashApprovalRequest, signal: AbortSignal) {
	signal.throwIfAborted();
	let cancel!: () => void;
	const cancelled = new Promise<never>((_, reject) => {
		cancel = () => reject(new ToolError("cancelled"));
		signal.addEventListener("abort", cancel, { once: true });
	});
	try {
		if ((await Promise.race([cancelled, confirm(Object.freeze(request), signal)])) !== true) {
			throw new ToolError("permission_denied");
		}
	} catch {
		throw new ToolError(signal.aborted ? "cancelled" : "permission_denied");
	} finally {
		signal.removeEventListener("abort", cancel);
	}
}

type ShellProgram = Pick<BashApprovalRequest, "shell" | "executable">;

function resolveProgram({ confirm, executable, isolation, jobs }: BashOptions): ShellProgram {
	if (typeof confirm !== "function") throw new TypeError("bash 需要宿主提供逐次确认回调");
	if (isolation !== undefined && isolation !== "workspace") throw new TypeError("未知的 Bash 隔离模式");
	if (jobs && isolation !== "workspace") throw new TypeError("后台任务需要工作区隔离");
	const windows = process.platform === "win32";
	const program =
		executable ??
		(windows ? join(process.env.ProgramFiles ?? "C:\\Program Files", "PowerShell", "7", "pwsh.exe") : "/bin/bash");
	if (!isAbsolute(program) || program.includes("\0")) throw new TypeError("Shell 路径必须是绝对路径");
	if (isolation === "workspace" && executable !== undefined && executable !== "/bin/bash")
		throw new TypeError("工作区隔离仅支持系统 Bash");
	return { executable: program, shell: windows ? "pwsh" : "bash" };
}

function description(options: BashOptions) {
	if (options.jobs)
		return "在所选项目中运行命令。开发服务用 action=start 启动后台任务，可指定预期 port；list 列任务，logs 和 stop 使用 job_id。启动、停止和前台执行需要逐次确认。";
	if (options.isolation) return "在选定的本机项目目录内隔离运行前台 Bash 命令，每次需用户确认。";
	return "在工作区目录启动前台命令，Unix 使用 Bash，Windows 使用 PowerShell。每次需用户确认，命令以宿主进程的系统权限运行。";
}

function plan(
	args: BashArgs,
	jobs?: BashJobs,
): Pick<BashApprovalRequest, "command" | "cwd" | "action" | "port" | "job_id" | "timeout_ms"> {
	if (args.action === "stop") {
		const stop = jobs?.list().find((job) => job.job_id === args.job_id);
		if (!stop) throw new ToolError("not_found");
		return { command: stop.command, cwd: stop.cwd, action: "stop", job_id: stop.job_id };
	}
	if (!args.command) throw new ToolError("invalid_arguments");
	const target = { command: args.command, cwd: args.cwd ?? "." };
	if (args.action === "start" || args.run_in_background) {
		return { ...target, action: "start", ...(args.port !== undefined && { port: args.port }) };
	}
	return { ...target, timeout_ms: args.timeout_ms ?? 30_000 };
}

async function foreground(request: BashApprovalRequest, signal: AbortSignal) {
	const input = { cwd: request.cwd, signal, timeoutMs: request.timeout_ms! };
	if (request.workspace_root) {
		return withWorkspaceBash(request.workspace_root, (spec) =>
			runForeground({ ...spec, ...input, args: [...spec.args, request.command] }),
		);
	}
	return runForeground({
		...input,
		executable: request.executable,
		args:
			request.shell === "pwsh"
				? ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", request.command]
				: ["--noprofile", "--norc", "-c", request.command],
		env: shellEnvironment(),
	});
}

export function createBashTool(options: BashOptions) {
	const { jobs, isolation, confirm } = options;
	const program = resolveProgram(options);
	const schema: z.ZodType<BashArgs> = jobs ? managedArgs.refine(validAction) : argsSchema;
	return bindTool(
		defineTool("bash", description(options), schema, async (args, { root, signal }) => {
			const scope = await openScope(root);
			if (jobs) {
				assertJobWorkspace(jobs, scope.root);
				if (args.action === "list") return { jobs: jobs.list() };
				if (args.action === "logs") return jobs.logs(args.job_id!);
			}
			const target = plan(args, jobs);
			const { path } = scopedPath(scope, target.cwd);
			const directory = await checkedDirectory(scope, path);
			const request: BashApprovalRequest = {
				...program,
				...target,
				cwd: path,
				...(isolation === "workspace" && { workspace_root: scope.root }),
			};
			await requireApproval(confirm, request, signal);
			signal.throwIfAborted();
			if (!sameEntry(directory, await checkedDirectory(scope, path))) throw new ToolError("conflict");
			switch (request.action) {
				case "stop":
					return jobs!.stop(request.job_id!);
				case "start":
					return startBashJob(
						jobs!,
						{ root: scope.root, cwd: path, command: request.command, port: request.port },
						signal,
					);
				default:
					return foreground(request, signal);
			}
		}),
	);
}
