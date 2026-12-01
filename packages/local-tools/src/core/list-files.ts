import { ToolError } from "./errors.ts";
import { maxResultBytes, maxResultsPerPage, walkFiles } from "./filesystem.ts";

import type { ToolContext } from "./tool.ts";
import { readTarget } from "./workspace.ts";

export type FilePage = { files: string[]; next_cursor: string | null };

function selectedFilePage(name: string, cursor: string | undefined, matches: (path: string) => boolean): FilePage {
	const files = name > (cursor ?? "") && matches(name) ? [name] : [];
	return { files, next_cursor: null };
}

export async function listFilePage(
	{ root, workspace, signal }: ToolContext,
	args: { path?: string; cursor?: string },
	matches: (path: string) => boolean,
): Promise<FilePage> {
	const {
		scope,
		target: { name },
		singleFile,
	} = await readTarget(root, workspace, args.path ?? ".");
	if (singleFile) return selectedFilePage(name, args.cursor, matches);
	const prefix = name === "." ? "" : `${name}/`;
	const cursor = args.cursor ?? "";
	if (cursor && !cursor.startsWith(prefix)) throw new ToolError("invalid_arguments");
	const files: string[] = [];
	let bytes = 0;
	for await (const path of walkFiles(scope, prefix, cursor, signal)) {
		if (!matches(path.slice(prefix.length))) continue;
		const pathBytes = Buffer.byteLength(JSON.stringify(path));
		if (files.length === maxResultsPerPage || bytes + pathBytes * 2 + 64 > maxResultBytes) {
			const last = files.at(-1);
			if (!last) throw new ToolError("too_large");
			return { files, next_cursor: last };
		}
		files.push(path);
		bytes += pathBytes + 1;
	}
	return { files, next_cursor: null };
}
