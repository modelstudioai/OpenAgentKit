import { z } from "zod";
import { filePath, fileRevision } from "../../core/arguments.ts";
import { ToolError } from "../../core/errors.ts";
import { mutateTextFile } from "../../core/mutate-file.ts";
import { defineTool } from "../../core/tool.ts";

function replaceUnique(text: string | undefined, oldString: string, newString: string) {
	if (text === undefined) throw new ToolError("conflict", "file_missing");
	const match = text.indexOf(oldString);
	if (match < 0) throw new ToolError("conflict", "match_not_found");
	if (text.indexOf(oldString, match + 1) >= 0) throw new ToolError("conflict", "match_not_unique");
	return text.slice(0, match) + newString + text.slice(match + oldString.length);
}

export const editTool = defineTool(
	"edit",
	"校验文件版本并替换唯一匹配的 UTF-8 文本片段。",
	z.strictObject({
		path: filePath,
		oldString: z.string().min(1),
		newString: z.string(),
		expectedRevision: fileRevision,
	}),
	(args, context) =>
		mutateTextFile(args, context, (original) => replaceUnique(original, args.oldString, args.newString)),
);
