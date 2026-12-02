import { sha256 } from "@noble/hashes/sha2.js";
import {
	type FileArguments,
	LineWindow,
	maxFileBytes,
	maxLargeFileLineBytes,
	ToolError,
	validateUtf8,
} from "../../../file-tools/index.js";
import { checkPermission, fileAt, hex, parentOf, verifyEntry } from "../../files.js";

export async function readFilePage(root: FileSystemDirectoryHandle, args: FileArguments<"read">, signal: AbortSignal) {
	const { parent, name } = await parentOf(root, args.path);
	const handle = await fileAt(parent, name);
	const file = await handle.getFile();
	const lines = new LineWindow(
		args.offset ?? 1,
		args.limit ?? 200,
		file.size <= maxFileBytes ? maxFileBytes : maxLargeFileLineBytes,
	);
	const digest = sha256.create();
	const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
	// Blob slices bound peak memory, including for a single very long line.
	for (let offset = 0; offset < file.size; offset += 32 * 1024) {
		signal.throwIfAborted();
		const chunk = new Uint8Array(await file.slice(offset, offset + 32 * 1024).arrayBuffer());
		if (chunk.includes(0)) throw new ToolError("not_text");
		validateUtf8(decoder, chunk);
		digest.update(chunk);
		lines.push(chunk);
	}
	validateUtf8(decoder);
	await verifyEntry(root, args.path, handle);
	const latest = await handle.getFile();
	if (latest.size !== file.size || latest.lastModified !== file.lastModified)
		throw new ToolError("conflict", "stale_revision");
	await checkPermission(root, "read");
	signal.throwIfAborted();
	return { path: args.path, ...lines.finish(), revision: hex(digest.digest()) };
}
