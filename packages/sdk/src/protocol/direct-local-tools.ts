import { z } from "zod";

const path = z.string().min(1).max(1024);
const directory = path.optional();
const pattern = z.string().min(1).max(256);

// 与宿主的实际 bind 回执逐项核对。浏览器协议模块不能加载 Node 文件系统或进程执行器。
const definitions = {
	kit_local_read: {
		description:
			"按工作区相对路径读取文本，起始行从 1 开始。用本机 A 更新云端 B 时只用此工具读取 A，写入目标是云端 B。原样复制须完整保留原编号、制表符与换行，勿附加行号或代码围栏。读取不全或已脱敏时停止原样复制并说明原因。",
		input: z.strictObject({
			path,
			start_line: z.number().int().positive().optional(),
			lines: z.number().int().positive().max(1000).optional(),
		}),
	},
	kit_local_list: {
		description: "列出工作区相对目录的直接子项。根目录请省略 path 或传点号（.），不能传空字符串。",
		input: z.strictObject({ path: directory }),
	},
	kit_local_glob: {
		description: "按工作区相对 glob 匹配文件，例如 **/*.ts。",
		input: z.strictObject({ path: directory, pattern }),
	},
	kit_local_grep: {
		description:
			"在工作区按字面文本搜索，可用 glob 筛选文件。结果中的文件名和行号用于定位，原样复制请读取源文件，汇总保留原有任务编号。",
		input: z.strictObject({ path: directory, query: z.string().min(1).max(512), pattern: pattern.optional() }),
	},
	kit_local_write: {
		description:
			"仅在目标为本机时，在已有目录新建或整份替换文件。用 A 更新 B、复制 A 到 B 时只写 B，禁止覆盖来源 A。原样复制须逐字保留原文。成功后不重复保存，拒绝或结果不明时停止。",
		input: z.strictObject({ path, content: z.string() }),
	},
	kit_local_edit: {
		description:
			"只修改本机目标文件中唯一匹配的 old_text。用 A 更新 B 时只编辑 B。询问修改时间、历史或如何修改时只查询，不编辑。拒绝或结果不明时停止。",
		input: z.strictObject({ path, old_text: z.string().min(1), new_text: z.string() }),
	},
	kit_local_shell: {
		description:
			"在本机工作区执行命令，例如 git status 或查询文件修改时间。Windows 使用 PowerShell，其他系统使用 /bin/sh。可访问工作区外内容。受保护轮不可用，不用命令替代被拒绝的写入。",
		input: z.strictObject({ command: z.string().min(1).max(8192) }),
	},
};

type DirectName = keyof typeof definitions;
const readNames = new Set(["kit_local_read", "kit_local_list", "kit_local_glob", "kit_local_grep"]);

export function isDirectLocalTool(name: unknown): name is DirectName {
	return typeof name === "string" && Object.hasOwn(definitions, name);
}

export function isLocalReadTool(name: unknown): name is DirectName {
	return typeof name === "string" && readNames.has(name);
}

export function isLocalExtension(name: unknown): name is string {
	return typeof name === "string" && /^kit_local_(?:mcp|skill_read|skill_run)_[a-zA-Z0-9_-]{1,43}$/.test(name);
}

export function directInputMatches(name: DirectName, input: unknown) {
	return definitions[name].input.safeParse(input).success;
}

export function directParameters(name: DirectName) {
	const { $schema: _, ...parameters } = z.toJSONSchema(definitions[name].input, { target: "draft-7" });
	return parameters;
}

export function directLocalDefinitions() {
	return Object.keys(definitions)
		.filter(isDirectLocalTool)
		.map((name) => ({
			type: "function" as const,
			name,
			description: `仅用于已授权的用户本机项目，可直接调用。来源不明先问位置。${definitions[name].description}`,
			parameters: directParameters(name),
		}));
}
