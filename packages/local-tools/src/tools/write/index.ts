import { z } from "zod";
import { filePath, fileRevision } from "../../core/arguments.ts";
import { type FileMutation, mutateTextFile } from "../../core/mutate-file.ts";
import { defineTool } from "../../core/tool.ts";

export type FileWrite = FileMutation;

export const writeTool = defineTool(
	"write",
	"创建 UTF-8 文本文件。覆盖时需提供当前文件版本。",
	z.strictObject({ path: filePath, content: z.string(), expectedRevision: fileRevision.optional() }),
	(args, context) => mutateTextFile(args, context, () => args.content),
);
