import { z } from "zod";
import { filePath } from "../../../file-tools/arguments.js";
import { fileContracts } from "../../../file-tools/file-contracts.js";
import type { FileRead } from "../../../file-tools/types.js";
import { readTextFile, withVerifiedFile } from "../../core/filesystem.js";
import { defineTool, parseArguments } from "../../core/tool.js";
import type { ToolContext } from "../../core/types.js";
import { readTarget } from "../../core/workspace.js";
import { readPage } from "./page.js";

const fileArguments = z.strictObject({ path: filePath });
export const readTool = defineTool(
	"read",
	fileContracts.read.description,
	fileContracts.read.schema,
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
