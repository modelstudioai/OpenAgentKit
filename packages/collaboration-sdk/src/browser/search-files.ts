import { Minimatch } from "minimatch";
import { isVisibleRelativePath, type OnSkipped } from "../file-tools/index.js";
import { checkPermission, fileError, relativePath } from "./files.js";

type Entry = { path: string; handle: FileSystemFileHandle };

async function entries(directory: FileSystemDirectoryHandle, nested: boolean, skipped?: OnSkipped) {
	const children: { name: string; handle: FileSystemHandle }[] = [];
	try {
		const iterable = directory as FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> };
		for await (const handle of iterable.values()) {
			if (isVisibleRelativePath(handle.name))
				children.push({ name: handle.kind === "directory" ? `${handle.name}/` : handle.name, handle });
		}
	} catch (error) {
		const code = fileError(error).code;
		if (!nested || (code !== "not_found" && code !== "permission_denied" && !(skipped && code === "io_error")))
			throw error;
		skipped?.("directories", code);
		return [];
	}
	return children.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export async function* walkFiles(
	directory: FileSystemDirectoryHandle,
	prefix: string,
	cursor: string,
	skipped?: OnSkipped,
	nested = false,
): AsyncGenerator<Entry> {
	for (const { name, handle } of await entries(directory, nested, skipped)) {
		const path = prefix + name;
		if (handle.kind === "file") {
			if (path > cursor) yield { path, handle: handle as FileSystemFileHandle };
		} else if (path > cursor || cursor.startsWith(path)) {
			yield* walkFiles(handle as FileSystemDirectoryHandle, path, cursor, skipped, true);
		}
	}
}

export function globMatcher(pattern: string) {
	// Node path.posix.matchesGlob uses POSIX separators and native case handling for glob expressions.
	return new Minimatch(pattern, {
		platform: "linux",
		nocomment: true,
		nonegate: true,
		windowsPathsNoEscape: true,
		optimizationLevel: 2,
		nocase: /^(Mac|Win)/i.test(navigator.platform),
		nocaseMagicOnly: true,
	});
}

export async function searchScope(root: FileSystemDirectoryHandle, requestedPath?: string) {
	const path = relativePath(requestedPath ?? ".");
	const prefix = path === "." ? "" : `${path}/`;
	await checkPermission(root, "read");
	return { path, prefix };
}
