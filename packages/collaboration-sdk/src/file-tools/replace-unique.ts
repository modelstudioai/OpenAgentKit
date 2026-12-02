import { ToolError } from "./errors.js";

export function replaceUnique(text: string | undefined, oldString: string, newString: string) {
	if (text === undefined) throw new ToolError("conflict", "file_missing");
	const match = text.indexOf(oldString);
	if (match < 0) throw new ToolError("conflict", "match_not_found");
	if (text.indexOf(oldString, match + 1) >= 0) throw new ToolError("conflict", "match_not_unique");
	return text.slice(0, match) + newString + text.slice(match + oldString.length);
}
