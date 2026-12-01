import { posix } from "node:path";
import { z } from "zod";
import { filePath, globPattern, pageCursor } from "../../core/arguments.ts";
import { listFilePage } from "../../core/list-files.ts";
import { defineTool } from "../../core/tool.ts";

export const globTool = defineTool(
	"glob",
	"在本机授权目录内按通配模式查找文件。列出所有可见普通文件时传 pattern 为 **/*，省略 path 即从授权根目录开始。使用 next_cursor 继续分页。",
	z.strictObject({ pattern: globPattern, path: filePath.optional(), cursor: pageCursor }),
	(args, context) => listFilePage(context, args, (path) => posix.matchesGlob(path, args.pattern)),
);
