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

export interface LocalBashJob {
	job_id: string;
	command: string;
	cwd: string;
	status: "starting" | "running" | "exited" | "stopped" | "failed";
	url?: string;
	exit_code?: number | null;
	error_tail?: string;
}

export interface LocalBashJobLogs {
	job: LocalBashJob;
	stdout: string;
	stderr: string;
	truncated: boolean;
}

/** One registry per host-authorized session and workspace selection. */
export interface BashJobs {
	list(): LocalBashJob[];
	logs(jobId: string): LocalBashJobLogs;
	stop(jobId: string): Promise<LocalBashJob>;
	close(): Promise<void>;
}

export interface BashResult {
	stdout: string;
	stderr: string;
	exit_code: number | null;
	signal: string | null;
	truncated: boolean;
}
