import { lstat } from "node:fs/promises";
import { basename, posix, resolve } from "node:path";
import type { z } from "zod";
import { errorCode } from "../../../file-tools/errors.js";
import { fileContracts } from "../../../file-tools/file-contracts.js";
import { collectMatches } from "../../../file-tools/match-lines.js";
import type { FileMatches, OnSkipped } from "../../../file-tools/types.js";
import { checkedDirectory, type FileScope, readTextFile, walkFiles } from "../../core/filesystem.js";
import { defineTool } from "../../core/tool.js";
import type { ToolContext } from "../../core/types.js";
import { readTarget } from "../../core/workspace.js";

type GrepArguments = z.infer<typeof fileContracts.grep.schema>;
async function searchableText(
	scope: FileScope,
	path: string,
	signal: AbortSignal,
	singleFile: boolean,
	skipped: OnSkipped,
) {
	try {
		return (await readTextFile(scope, path, signal, false)).text;
	} catch (error) {
		signal.throwIfAborted();
		if (singleFile) throw error;
		const code = errorCode(error);
		// 授权本身失效必须终止整次搜索。普通文件的读取失败则保留已有匹配并统计。
		await checkedDirectory(scope, scope.root);
		skipped("files", code);
	}
}

async function* searchTexts({ root, workspace, signal }: ToolContext, args: GrepArguments, skipped: OnSkipped) {
	const { scope, target, singleFile: selectedFile } = await readTarget(root, workspace, args.path ?? ".");
	const singleFile = selectedFile || (await lstat(target.path)).isFile();
	const prefix = target.name === "." ? "" : `${target.name}/`;
	const files = singleFile
		? [target.name]
		: walkFiles(scope, prefix, "", signal, (reason) => skipped("directories", reason));
	for await (const path of files) {
		const relativePath = singleFile ? basename(path) : path.slice(prefix.length);
		if (args.include && !posix.matchesGlob(relativePath, args.include)) continue;
		const text = await searchableText(scope, resolve(scope.root, path), signal, singleFile, skipped);
		if (text !== undefined) yield { path, text };
	}
}

async function grep(args: GrepArguments, context: ToolContext): Promise<FileMatches> {
	return collectMatches(args, (skipped) => searchTexts(context, args, skipped));
}

export const grepTool = defineTool("grep", fileContracts.grep.description, fileContracts.grep.schema, grep);
