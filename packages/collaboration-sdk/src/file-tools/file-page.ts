import { ToolError } from "./errors.js";
import { maxResultBytes, maxResultsPerPage } from "./file-text.js";
import type { FilePage } from "./types.js";

const encoder = new TextEncoder();

export async function collectFilePage(
	paths: AsyncIterable<string>,
	matches: (path: string) => boolean,
): Promise<FilePage> {
	const files: string[] = [];
	let bytes = 0;
	for await (const path of paths) {
		if (!matches(path)) continue;
		const pathBytes = encoder.encode(JSON.stringify(path)).length;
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
