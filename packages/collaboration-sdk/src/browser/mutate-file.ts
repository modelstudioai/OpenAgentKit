import { sha256 } from "@noble/hashes/sha2.js";
import { fileDiff, maxFileBytes, ToolError } from "../file-tools/index.js";
import { checkPermission, fileAt, hex, parentOf, shortText, verifyEntry } from "./files.js";

type FileTarget = { path: string; expectedRevision?: string };
type ContentFor = (original: string | undefined) => string;

async function existingFile(parent: FileSystemDirectoryHandle, name: string) {
	try {
		return await fileAt(parent, name);
	} catch (error) {
		if (error instanceof DOMException && error.name === "NotFoundError") return undefined;
		throw error;
	}
}

async function originalFile(existing: FileSystemFileHandle | undefined, expectedRevision: string | undefined) {
	if (existing && !expectedRevision) throw new ToolError("conflict", "revision_required");
	if (!existing && expectedRevision) throw new ToolError("conflict", "file_missing");
	const original = existing ? await shortText(await existing.getFile()) : undefined;
	if (original?.revision !== expectedRevision) throw new ToolError("conflict", "stale_revision");
	return original;
}

async function writeText(
	root: FileSystemDirectoryHandle,
	args: FileTarget,
	signal: AbortSignal,
	contentFor: ContentFor,
) {
	signal.throwIfAborted();
	await checkPermission(root, "readwrite");
	const { parent, name } = await parentOf(root, args.path);
	const existing = await existingFile(parent, name);
	const original = await originalFile(existing, args.expectedRevision);
	const content = contentFor(original?.text);
	if (content.includes("\0")) throw new ToolError("not_text");
	const bytes = new TextEncoder().encode(content);
	if (bytes.byteLength > maxFileBytes) throw new ToolError("too_large");
	const diff = fileDiff(original?.text ?? "", new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
	await checkPermission(root, "readwrite");
	if (!existing && (await existingFile(parent, name))) throw new ToolError("conflict", "revision_required");
	signal.throwIfAborted();
	const handle = existing ?? (await fileAt(parent, name, true));
	let writable: FileSystemWritableFileStream | undefined;
	try {
		signal.throwIfAborted();
		writable = await handle.createWritable();
		signal.throwIfAborted();
		await writable.write(bytes);
		await checkPermission(root, "readwrite");
		await verifyEntry(root, args.path, handle);
		const beforeCommit = await handle.getFile();
		if (original ? (await shortText(beforeCommit)).revision !== original.revision : beforeCommit.size !== 0) {
			throw new ToolError("conflict", "stale_revision");
		}
		signal.throwIfAborted();
		await writable.close();
	} catch (error) {
		await writable?.abort().catch(() => {});
		// get-or-create does not prove that this call owns the entry.
		if (!existing) throw new ToolError("conflict", "partial_create");
		throw error;
	}
	return { path: args.path, revision: hex(sha256(bytes)), operation: existing ? "update" : "create", diff };
}

export async function mutateFile(
	root: FileSystemDirectoryHandle,
	args: FileTarget,
	signal: AbortSignal,
	contentFor: ContentFor,
) {
	// One origin-wide lock also covers two grants for overlapping directories in different tabs.
	if (!navigator.locks) throw new ToolError("permission_denied");
	return navigator.locks.request("openagentkit.directory-tools.write", { signal }, () =>
		writeText(root, args, signal, contentFor),
	);
}
