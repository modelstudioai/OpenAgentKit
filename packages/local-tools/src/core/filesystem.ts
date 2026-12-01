import { createHash } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { type FileHandle, lstat, open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { errorCode, type LocalFileToolErrorCode, ToolError } from "./errors.ts";

export const maxFileBytes = 64 * 1024;
export const maxResultBytes = 64 * 1024;
export const maxResultsPerPage = 100;
const bigint = { bigint: true } as const;

export type FileVersion = { path: string; revision: string };

export interface FileScope {
	configuredRoot: string;
	root: string;
	identity: BigIntStats;
	parent?: FileScope;
}

export function sameEntry(first: BigIntStats, second: BigIntStats) {
	return first.dev === second.dev && first.ino === second.ino;
}

export function sameVersion(first: BigIntStats, second: BigIntStats) {
	return (
		sameEntry(first, second) &&
		first.size === second.size &&
		first.mtimeNs === second.mtimeNs &&
		first.ctimeNs === second.ctimeNs
	);
}

export function isVisibleRelativePath(path: string) {
	return (
		!path.includes("\\") &&
		!path.includes(":") &&
		!path.includes("\0") &&
		path.split("/").every((part) => part.length > 0 && !part.startsWith("."))
	);
}

export function relativeToRoot(root: string, path: string) {
	const name = relative(root, path).split(sep).join("/");
	return !name ? "." : isVisibleRelativePath(name) ? name : undefined;
}

function absoluteRoot(path: string) {
	if (!isAbsolute(path) || path.includes("\0")) throw new TypeError("本地文件工具根目录必须是绝对路径");
	return resolve(path);
}

export function normalizeRoots(rootPath: string, allowed: readonly string[] = []) {
	const root = absoluteRoot(rootPath);
	const writableRoots = allowed.map((path) => {
		const relativePath = relativeToRoot(root, absoluteRoot(path));
		if (!relativePath) throw new TypeError("本地文件工具的可写目录必须在授权根目录内");
		return relativePath;
	});
	return { root, writableRoots };
}

export async function openScope(configuredRoot: string): Promise<FileScope> {
	const root = await realpath(configuredRoot);
	const identity = await lstat(root, bigint);
	if (!identity.isDirectory()) throw new ToolError("not_directory");
	return { configuredRoot, root, identity };
}

export function scopedPath(scope: FileScope, requested: string) {
	const path = requested === "~" || requested.startsWith("~/") ? homedir() + requested.slice(1) : requested;
	if (path.includes("\0") || path.split(/[\\/]/).includes("..")) throw new ToolError("out_of_scope");
	const name = isAbsolute(path)
		? (relativeToRoot(scope.configuredRoot, path) ?? relativeToRoot(scope.root, path))
		: path === "." || isVisibleRelativePath(path)
			? path
			: undefined;
	if (!name) throw new ToolError("out_of_scope");
	return { name, path: resolve(scope.root, name) };
}

async function verifyRoot(scope: FileScope) {
	if (scope.parent) await verifyRoot(scope.parent);
	if (
		(await realpath(scope.configuredRoot)) !== scope.root ||
		!sameEntry(scope.identity, await lstat(scope.root, bigint))
	)
		throw new ToolError("conflict");
}

export async function checkedDirectory(scope: FileScope, path: string) {
	if (!relativeToRoot(scope.root, path)) throw new ToolError("out_of_scope");
	const stats = await lstat(path, bigint);
	if (stats.isSymbolicLink() || (await realpath(path)) !== path) throw new ToolError("out_of_scope");
	if (!stats.isDirectory()) throw new ToolError("not_directory");
	await verifyRoot(scope);
	return stats;
}

export function revisionOf(bytes: Uint8Array) {
	return createHash("sha256").update(bytes).digest("hex");
}

export function textLines(text: string) {
	return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

async function verifyFile(scope: FileScope, path: string, snapshot: BigIntStats) {
	const actual = await lstat(path, bigint);
	if (!actual.isFile() || !sameVersion(snapshot, actual) || (await realpath(path)) !== path)
		throw new ToolError("conflict");
	await verifyRoot(scope);
}

async function readBytes(file: FileHandle, signal: AbortSignal) {
	const buffer = Buffer.alloc(maxFileBytes + 1);
	let size = 0;
	while (size < buffer.length) {
		signal.throwIfAborted();
		const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
		if (!bytesRead) break;
		size += bytesRead;
	}
	if (size > maxFileBytes) throw new ToolError("too_large");
	return buffer.subarray(0, size);
}

function decodeText(bytes: Buffer) {
	if (bytes.includes(0)) throw new ToolError("not_text");
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		throw new ToolError("not_text");
	}
}

export async function withVerifiedFile<T>(
	scope: FileScope,
	path: string,
	signal: AbortSignal,
	followLinks: boolean,
	read: (file: FileHandle, snapshot: BigIntStats) => Promise<T>,
) {
	signal.throwIfAborted();
	const resolved = await realpath(path);
	if (!relativeToRoot(scope.root, resolved) || (!followLinks && resolved !== path)) throw new ToolError("out_of_scope");
	const checked = await lstat(resolved, bigint);
	if (!checked.isFile()) throw new ToolError("not_file");
	const file = await open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
	try {
		const opened = await file.stat(bigint);
		if (!opened.isFile() || !sameVersion(checked, opened)) throw new ToolError("conflict");
		await verifyFile(scope, resolved, opened);
		const result = await read(file, opened);
		await verifyFile(scope, resolved, opened);
		if ((await realpath(path)) !== resolved) throw new ToolError("conflict");
		signal.throwIfAborted();
		return result;
	} finally {
		await file.close();
	}
}

export async function readTextFile(scope: FileScope, path: string, signal: AbortSignal, followLinks: boolean) {
	return withVerifiedFile(scope, path, signal, followLinks, async (file, stats) => {
		if (stats.size > maxFileBytes) throw new ToolError("too_large");
		const bytes = await readBytes(file, signal);
		return { text: decodeText(bytes), revision: revisionOf(bytes), stats };
	});
}

type SkippedDirectory = (reason: LocalFileToolErrorCode) => void;

async function directoryEntries(scope: FileScope, path: string, nested: boolean, skipped?: SkippedDirectory) {
	try {
		const before = await checkedDirectory(scope, path);
		const entries = await readdir(path, { withFileTypes: true });
		if (!sameEntry(before, await checkedDirectory(scope, path))) throw new ToolError("conflict");
		return entries
			.filter((entry) => isVisibleRelativePath(entry.name) && (entry.isDirectory() || entry.isFile()))
			.map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
			.sort();
	} catch (error) {
		// 子目录在遍历期间可能被移走或变得不可读。顶层错误仍需回给调用方。
		const code = errorCode(error);
		if (nested && (code === "not_found" || code === "permission_denied" || (skipped && code === "io_error"))) {
			await verifyRoot(scope);
			skipped?.(code);
			return [];
		}
		throw error;
	}
}

export async function* walkFiles(
	scope: FileScope,
	prefix: string,
	cursor: string,
	signal: AbortSignal,
	skipped?: SkippedDirectory,
	nested = false,
): AsyncGenerator<string> {
	signal.throwIfAborted();
	for (const entry of await directoryEntries(scope, resolve(scope.root, prefix), nested, skipped)) {
		signal.throwIfAborted();
		const name = prefix + entry;
		if (name.endsWith("/")) {
			if (name > cursor || cursor.startsWith(name)) yield* walkFiles(scope, name, cursor, signal, skipped, true);
		} else if (name > cursor) {
			yield name;
		}
	}
}
