import { ToolError } from "./errors.js";
import type { FileArguments } from "./file-contracts.js";
import { maxResultBytes, maxResultsPerPage, textLines } from "./file-text.js";

import type { FileMatches, OnSkipped } from "./types.js";

export function matchIndex({ pattern, literal }: FileArguments<"grep">): (line: string) => number {
	if (literal) return (line) => line.indexOf(pattern);
	try {
		const regex = new RegExp(pattern);
		return (line) => regex.exec(line)?.index ?? -1;
	} catch {
		throw new ToolError("invalid_arguments");
	}
}

export function* matchedLines(path: string, text: string, indexOf: (line: string) => number) {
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

const encoder = new TextEncoder();
export async function collectMatches(
	args: FileArguments<"grep">,
	texts: (skipped: OnSkipped) => AsyncIterable<{ path: string; text: string }>,
): Promise<FileMatches> {
	const indexOf = matchIndex(args);
	const result: FileMatches = { matches: [], truncated: false };
	const skipped: OnSkipped = (kind, reason) => {
		result.skipped ??= {};
		result.skipped[kind] ??= {};
		const counts = result.skipped[kind];
		counts[reason] = (counts[reason] ?? 0) + 1;
	};
	let bytes = 64;
	for await (const { path, text } of texts(skipped)) {
		for (const { excerpt, partial } of matchedLines(path, text, indexOf)) {
			bytes += encoder.encode(JSON.stringify(excerpt)).length + 1;
			if (result.matches.length === maxResultsPerPage || bytes > maxResultBytes) return { ...result, truncated: true };
			result.matches.push(excerpt);
			result.truncated ||= partial;
		}
	}
	return result;
}
