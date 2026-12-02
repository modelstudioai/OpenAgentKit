import { ToolError } from "../../file-tools/errors.js";
import { collectFilePage } from "../../file-tools/file-page.js";
import type { FilePage } from "../../file-tools/types.js";
import { walkFiles } from "./filesystem.js";

import type { ToolContext } from "./types.js";
import { readTarget } from "./workspace.js";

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
	return collectFilePage(walkFiles(scope, prefix, cursor, signal), (path) => matches(path.slice(prefix.length)));
}
