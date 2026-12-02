import { fileContracts } from "../../../file-tools/file-contracts.js";
import { mutateTextFile } from "../../core/mutate-file.js";
import { defineTool } from "../../core/tool.js";

export const writeTool = defineTool(
	"write",
	fileContracts.write.description,
	fileContracts.write.schema,
	(args, context) => mutateTextFile(args, context, () => args.content),
);
