import { fileContracts } from "../../../file-tools/file-contracts.js";
import { replaceUnique } from "../../../file-tools/replace-unique.js";
import { mutateTextFile } from "../../core/mutate-file.js";
import { defineTool } from "../../core/tool.js";

export const editTool = defineTool("edit", fileContracts.edit.description, fileContracts.edit.schema, (args, context) =>
	mutateTextFile(args, context, (original) => replaceUnique(original, args.oldString, args.newString)),
);
