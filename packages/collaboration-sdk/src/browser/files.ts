import { sha256 } from "@noble/hashes/sha2.js";
import { isVisibleRelativePath, maxFileBytes, ToolError } from "../file-tools/index.js";

export type BrowserAccess = "read" | "readwrite";

export async function hasPermission(handle: FileSystemDirectoryHandle, mode: BrowserAccess) {
	const permissions = handle as FileSystemDirectoryHandle & {
		queryPermission?(descriptor: { mode: BrowserAccess }): Promise<PermissionState>;
	};
	return (await permissions.queryPermission?.({ mode })) === "granted";
}

export async function checkPermission(handle: FileSystemDirectoryHandle, mode: BrowserAccess) {
	if (!(await hasPermission(handle, mode))) throw new ToolError("permission_denied");
}

export function fileError(error: unknown) {
	if (error instanceof ToolError) return error;
	if (error instanceof DOMException) {
		switch (error.name) {
			case "NotAllowedError":
			case "SecurityError":
				return new ToolError("permission_denied");
			case "NotFoundError":
				return new ToolError("not_found");
			case "AbortError":
				return new ToolError("cancelled");
			case "NoModificationAllowedError":
			case "InvalidStateError":
			case "NotReadableError":
				return new ToolError("conflict");
		}
	}
	return new ToolError("io_error");
}

export function relativePath(path: string) {
	if (path !== "." && (!isVisibleRelativePath(path) || path === "~" || path.startsWith("~/"))) {
		throw new ToolError("out_of_scope");
	}
	return path;
}

export async function directoryAt(root: FileSystemDirectoryHandle, path: string) {
	let current = root;
	if (relativePath(path) === ".") return current;
	for (const part of path.split("/")) {
		try {
			current = await current.getDirectoryHandle(part);
		} catch (error) {
			if (error instanceof DOMException && error.name === "TypeMismatchError") throw new ToolError("not_directory");
			throw error;
		}
	}
	return current;
}

export async function parentOf(root: FileSystemDirectoryHandle, path: string) {
	if (relativePath(path) === ".") throw new ToolError("not_file");
	const parts = path.split("/");
	const name = parts.pop()!;
	return { parent: await directoryAt(root, parts.join("/") || "."), name };
}

export async function fileAt(parent: FileSystemDirectoryHandle, name: string, create = false) {
	try {
		return await parent.getFileHandle(name, { create });
	} catch (error) {
		if (error instanceof DOMException && error.name === "TypeMismatchError") throw new ToolError("not_file");
		throw error;
	}
}

export function hex(bytes: Uint8Array) {
	return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

export async function shortText(file: File) {
	if (file.size > maxFileBytes) throw new ToolError("too_large");
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (bytes.includes(0)) throw new ToolError("not_text");
	try {
		return {
			text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
			revision: hex(sha256(bytes)),
		};
	} catch {
		throw new ToolError("not_text");
	}
}

export async function verifyEntry(root: FileSystemDirectoryHandle, path: string, handle: FileSystemFileHandle) {
	const { parent, name } = await parentOf(root, path);
	if (!(await handle.isSameEntry(await fileAt(parent, name)))) throw new ToolError("conflict", "stale_revision");
}
