const messages = {
	unknown_tool: "未知的本地文件工具",
	invalid_arguments: "本地文件工具参数无效",
	permission_denied: "当前授权不允许访问该路径或执行此操作",
	sandbox_unavailable: "当前宿主无法为本机命令启用工作区隔离",
	out_of_scope: "路径超出授权目录或包含不允许的路径段",
	not_found: "找不到指定的文件或目录",
	not_file: "只能操作普通文件",
	not_directory: "路径不是可访问的普通目录",
	not_text: "只能操作 UTF-8 文本",
	too_large: "文件或工具结果超过大小限制",
	conflict: "文件已变更、已存在或无法唯一匹配指定文本",
	timeout: "本地工具执行超时",
	cancelled: "本地工具调用已取消",
	io_error: "本地文件操作失败",
} as const;

const conflicts = {
	revision_required: "文件已存在，请先读取当前版本，再使用 expectedRevision 覆盖。",
	file_missing: "指定版本的文件已不存在，请重新检查路径。",
	partial_create: "新建内容未确认提交，目标文件可能已存在。请先读取目标路径，核对内容和版本后再决定如何重试。",
	stale_revision: "文件版本已变化，请重新读取文件并使用最新的 revision。",
	match_not_found: "没有找到指定原文，请重新读取文件并核对 oldString。",
	match_not_unique: "原文匹配了多处，请在 oldString 中补充相邻上下文以唯一定位。",
} as const;
type ConflictReason = keyof typeof conflicts;

export type LocalFileToolErrorCode = keyof typeof messages;
export type LocalFileToolFailure = {
	ok: false;
	error: { code: LocalFileToolErrorCode; reason?: ConflictReason; message: string };
};

export class ToolError extends Error {
	readonly code: LocalFileToolErrorCode;

	readonly reason?: ConflictReason;

	constructor(code: LocalFileToolErrorCode, reason?: ConflictReason) {
		super(reason ? conflicts[reason] : messages[code]);
		this.code = code;
		this.reason = reason;
	}
}

export function errorCode(error: unknown): LocalFileToolErrorCode {
	if (error instanceof ToolError) return error.code;
	switch ((error as { code?: string } | undefined)?.code) {
		case "EACCES":
		case "EPERM":
		case "EROFS":
			return "permission_denied";
		case "ENOENT":
			return "not_found";
		case "EEXIST":
			return "conflict";
		case "ENOTDIR":
			return "not_directory";
		case "ELOOP":
			return "out_of_scope";
		default:
			return "io_error";
	}
}

export function failure(code: LocalFileToolErrorCode, reason?: ConflictReason): LocalFileToolFailure {
	return {
		ok: false,
		error: { code, message: reason ? conflicts[reason] : messages[code], ...(reason ? { reason } : {}) },
	};
}
