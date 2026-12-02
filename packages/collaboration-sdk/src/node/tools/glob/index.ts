import { posix } from "node:path";
import { fileContracts } from "../../../file-tools/file-contracts.js";
import { listFilePage } from "../../core/list-files.js";
import { defineTool } from "../../core/tool.js";

export const globTool = defineTool("glob", fileContracts.glob.description, fileContracts.glob.schema, (args, context) =>
	listFilePage(context, args, (path) => posix.matchesGlob(path, args.pattern)),
);
