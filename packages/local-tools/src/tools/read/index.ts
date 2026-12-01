import { z } from "zod";
import { filePath } from "../../core/arguments.ts";
import { type FileVersion, readTextFile, withVerifiedFile } from "../../core/filesystem.ts";
import { defineTool, parseArguments, type ToolContext } from "../../core/tool.ts";
import { readTarget } from "../../core/workspace.ts";
import { readPage } from "./page.ts";

export type FileRead = FileVersion & { content: string; next_offset: number | null; truncated_lines?: number[] };

const fileArguments = z.strictObject({ path: filePath });
const readArguments = fileArguments.extend({
	offset: z.int().min(1).optional().describe("从 1 开始的行号，默认 1"),
	limit: z.int().min(1).max(1000).optional().describe("返回行数，默认 200"),
});

export const readTool = defineTool(
	"read",
	"按行分页读取 UTF-8 文件，返回全文版本。next_offset 指向下一页，truncated_lines 列出超长行仅返回前缀的原行号。选单个文件时 path 可传点号（.）；选目录时传相对路径。",
	readArguments,
	async ({ path, offset = 1, limit = 200 }, { root, workspace, signal }): Promise<FileRead> => {
		const { scope, target, singleFile } = await readTarget(root, workspace, path);
		const page = await withVerifiedFile(scope, target.path, signal, !singleFile, (file, stats) =>
			readPage(file, stats.size, offset, limit, signal),
		);
		return { path: target.name, ...page };
	},
);

// 已创建的 Agents 会话需要原来的纯文本回执。
export async function runLegacyRead(args: unknown, { root, workspace, signal }: ToolContext) {
	const { path } = parseArguments(fileArguments, args);
	const { scope, target, singleFile } = await readTarget(root, workspace, path);
	const file = await readTextFile(scope, target.path, signal, !singleFile);
	return file.text.replace(/^\uFEFF/, "");
}
