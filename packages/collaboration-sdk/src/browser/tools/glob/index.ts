import { collectFilePage, type FileArguments, ToolError } from "../../../file-tools/index.js";
import { directoryAt } from "../../files.js";
import { globMatcher, searchScope, walkFiles } from "../../search-files.js";

async function* paths(root: FileSystemDirectoryHandle, path: string, prefix: string, cursor: string) {
	for await (const entry of walkFiles(await directoryAt(root, path), prefix, cursor)) yield entry.path;
}

export async function globFiles(root: FileSystemDirectoryHandle, args: FileArguments<"glob">) {
	const { path, prefix } = await searchScope(root, args.path);
	const cursor = args.cursor ?? "";
	if (cursor && !cursor.startsWith(prefix)) throw new ToolError("invalid_arguments");
	const pattern = globMatcher(args.pattern);
	return collectFilePage(paths(root, path, prefix, cursor), (name) => pattern.match(name.slice(prefix.length)));
}
