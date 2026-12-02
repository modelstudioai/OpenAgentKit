import { z } from "zod";
import { filePath, fileRevision, globPattern, pageCursor } from "./arguments.js";

import type { FileToolName } from "./types.js";

export const fileContracts = {
	read: {
		description:
			"按行分页读取 UTF-8 文件，返回全文版本。next_offset 指向下一页，truncated_lines 列出超长行仅返回前缀的原行号。选单个文件时 path 可传点号（.）；选目录时传相对路径。",
		schema: z.strictObject({
			path: filePath,
			offset: z.int().min(1).optional().describe("从 1 开始的行号，默认 1"),
			limit: z.int().min(1).max(1000).optional().describe("返回行数，默认 200"),
		}),
	},
	glob: {
		description:
			"在本机授权目录内按通配模式查找文件。列出所有可见普通文件时传 pattern 为 **/*，省略 path 即从授权根目录开始。使用 next_cursor 继续分页。",
		schema: z.strictObject({ pattern: globPattern, path: filePath.optional(), cursor: pageCursor }),
	},
	grep: {
		description:
			"搜索授权目录内的 UTF-8 文本并返回匹配片段。truncated 表示结果截断，skipped 按原因列出已遇到但未搜索的文件或子目录数量。",
		schema: z.strictObject({
			pattern: z.string().min(1).max(1024).describe("按行匹配的正则或字面量"),
			path: filePath.optional(),
			include: globPattern.optional(),
			literal: z.boolean().optional().describe("启用字面量匹配，默认按正则匹配"),
		}),
	},
	write: {
		description: "创建 UTF-8 文本文件。覆盖时需提供当前文件版本。",
		schema: z.strictObject({ path: filePath, content: z.string(), expectedRevision: fileRevision.optional() }),
	},
	edit: {
		description: "校验文件版本并替换唯一匹配的 UTF-8 文本片段。",
		schema: z.strictObject({
			path: filePath,
			oldString: z.string().min(1),
			newString: z.string(),
			expectedRevision: fileRevision,
		}),
	},
} as const satisfies Record<FileToolName, { description: string; schema: z.ZodType }>;
export type FileArguments<Name extends FileToolName> = z.output<(typeof fileContracts)[Name]["schema"]>;

export function fileParameters(
	name: FileToolName,
	pathDescription?: string,
): { type: "object"; [key: string]: unknown } {
	const { $schema: _schema, ...rest } = z.toJSONSchema(fileContracts[name].schema, { target: "draft-7" });
	const path = rest.properties?.path;
	if (pathDescription && typeof path === "object") path.description = pathDescription;
	return { ...rest, type: "object" };
}
