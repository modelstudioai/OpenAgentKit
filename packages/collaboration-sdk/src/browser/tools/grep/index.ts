import { collectMatches, type FileArguments, type OnSkipped, ToolError } from "../../../file-tools/index.js";
import { checkPermission, directoryAt, fileError, parentOf, shortText } from "../../files.js";
import { globMatcher, searchScope, walkFiles } from "../../search-files.js";

async function searchTarget(root: FileSystemDirectoryHandle, path: string, prefix: string, skipped: OnSkipped) {
	try {
		return { single: false, files: walkFiles(await directoryAt(root, path), prefix, "", skipped) };
	} catch (error) {
		if (!(error instanceof ToolError) || error.code !== "not_directory") throw error;
		const { parent, name } = await parentOf(root, path);
		return { single: true, files: [{ path, handle: await parent.getFileHandle(name) }] };
	}
}

async function* texts(
	root: FileSystemDirectoryHandle,
	path: string,
	prefix: string,
	include: string | undefined,
	skipped: OnSkipped,
) {
	const pattern = include && globMatcher(include);
	const { files, single } = await searchTarget(root, path, prefix, skipped);
	for await (const entry of files) {
		if (pattern && !pattern.match(single ? entry.handle.name : entry.path.slice(prefix.length))) continue;
		try {
			const { text } = await shortText(await entry.handle.getFile());
			yield { path: entry.path, text };
		} catch (error) {
			if (single) throw error;
			await checkPermission(root, "read");
			skipped("files", fileError(error).code);
		}
	}
}

export async function grepFiles(root: FileSystemDirectoryHandle, args: FileArguments<"grep">) {
	const { path, prefix } = await searchScope(root, args.path);
	return collectMatches(args, (skipped) => texts(root, path, prefix, args.include, skipped));
}
