import { lstat } from "node:fs/promises";
import { basename, posix, resolve } from "node:path";
import { z } from "zod";
import { filePath, globPattern } from "../../core/arguments.ts";
import { errorCode, type LocalFileToolErrorCode, ToolError } from "../../core/errors.ts";
import {
	checkedDirectory,
	type FileScope,
	maxResultBytes,
	maxResultsPerPage,
	readTextFile,
	textLines,
	walkFiles,
} from "../../core/filesystem.ts";
import { defineTool, type ToolContext } from "../../core/tool.ts";
import { readTarget } from "../../core/workspace.ts";

const grepArguments = z.strictObject({
	pattern: z.string().min(1).max(1024).describe("按行匹配的正则或字面量"),
	path: filePath.optional(),
	include: globPattern.optional(),
	literal: z.boolean().optional().describe("启用字面量匹配，默认按正则匹配"),
});
type GrepArguments = z.infer<typeof grepArguments>;
type ReasonCounts = Partial<Record<LocalFileToolErrorCode, number>>;
type Skipped = { files?: ReasonCounts; directories?: ReasonCounts };
type OnSkipped = (kind: keyof Skipped, reason: LocalFileToolErrorCode) => void;
export type FileMatches = {
	matches: { path: string; line: number; text: string }[];
	truncated: boolean;
	skipped?: Skipped;
};

function matchIndex({ pattern, literal }: GrepArguments): (line: string) => number {
	if (literal) return (line) => line.indexOf(pattern);
	try {
		const regex = new RegExp(pattern);
		return (line) => regex.exec(line)?.index ?? -1;
	} catch {
		throw new ToolError("invalid_arguments");
	}
}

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

function* matchedLines(path: string, text: string, indexOf: (line: string) => number) {
	for (const [index, rawLine] of textLines(text).entries()) {
		const line = rawLine.replace(/\r?\n$/, "");
		const match = indexOf(line);
		if (match < 0) continue;
		const start = Math.max(0, match - 96);
		const end = Math.min(start + 512, line.length);
		yield {
			excerpt: {
				path,
				line: index + 1,
				text: `${start > 0 ? "…" : ""}${line.slice(start, end)}${end < line.length ? "…" : ""}`,
			},
			partial: start > 0 || end < line.length,
		};
	}
}

async function grep(args: GrepArguments, context: ToolContext): Promise<FileMatches> {
	const indexOf = matchIndex(args);
	const result: FileMatches = { matches: [], truncated: false };
	const skipped: OnSkipped = (kind, reason) => {
		result.skipped ??= {};
		result.skipped[kind] ??= {};
		const counts = result.skipped[kind];
		counts[reason] = (counts[reason] ?? 0) + 1;
	};
	let bytes = 64;
	for await (const { path, text } of searchTexts(context, args, skipped)) {
		for (const { excerpt, partial } of matchedLines(path, text, indexOf)) {
			bytes += Buffer.byteLength(JSON.stringify(excerpt)) + 1;
			if (result.matches.length === maxResultsPerPage || bytes > maxResultBytes) return { ...result, truncated: true };
			result.matches.push(excerpt);
			result.truncated ||= partial;
		}
	}
	return result;
}

export const grepTool = defineTool(
	"grep",
	"搜索授权目录内的 UTF-8 文本并返回匹配片段。truncated 表示结果截断，skipped 按原因列出已遇到但未搜索的文件或子目录数量。",
	grepArguments,
	grep,
);
