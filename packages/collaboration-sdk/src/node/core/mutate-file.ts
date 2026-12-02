import { randomUUID } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { link, lstat, open, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { errorCode, ToolError } from "../../file-tools/errors.js";
import { fileDiff } from "../../file-tools/file-diff.js";
import type { FileWrite } from "../../file-tools/types.js";
import {
	checkedDirectory,
	type FileScope,
	maxFileBytes,
	readTextFile,
	relativeToRoot,
	revisionOf,
	sameEntry,
	sameVersion,
	scopedPath,
} from "./filesystem.js";

import type { ToolContext } from "./types.js";
import { openGrantedRoot } from "./workspace.js";

type Snapshot = Awaited<ReturnType<typeof readTextFile>>;
const pendingWrites = new Map<string, Promise<void>>();
const bigint = { bigint: true } as const;

async function serializedWrite<T>(path: string, run: () => Promise<T>) {
	// 大小写及 Unicode 规范化的路径别名共用一个写入队列。
	const key = path.normalize("NFC").toLowerCase();
	const write = (pendingWrites.get(key) ?? Promise.resolve()).then(run);
	const settled = write.then(
		() => undefined,
		() => undefined,
	);
	pendingWrites.set(key, settled);
	try {
		return await write;
	} finally {
		if (pendingWrites.get(key) === settled) pendingWrites.delete(key);
	}
}

async function existingEntry(path: string) {
	try {
		return await lstat(path, bigint);
	} catch (error) {
		if (errorCode(error) !== "not_found") throw error;
	}
}

async function checkedOriginal(scope: FileScope, target: string, expected: string | undefined, signal: AbortSignal) {
	const entry = await existingEntry(target);
	if (entry?.isSymbolicLink()) throw new ToolError("out_of_scope");
	if (!expected && !entry) return;
	if (!expected) throw new ToolError("conflict", "revision_required");
	if (!entry) throw new ToolError("conflict", "file_missing");
	const original = await readTextFile(scope, target, signal, false);
	if (original.revision !== expected) throw new ToolError("conflict", "stale_revision");
	return original;
}

async function discardStage(scope: FileScope, temporary: string, identity: BigIntStats, parentIdentity: BigIntStats) {
	try {
		const entry = await existingEntry(temporary);
		if (
			entry &&
			sameEntry(identity, entry) &&
			sameEntry(parentIdentity, await checkedDirectory(scope, dirname(temporary)))
		)
			await unlink(temporary);
	} catch {
		// 临时文件清理失败时保留原调用结果。
	}
}

async function atomicWrite(
	scope: FileScope,
	target: string,
	parent: string,
	parentIdentity: BigIntStats,
	original: Snapshot | undefined,
	bytes: Buffer,
	signal: AbortSignal,
) {
	if (!sameEntry(parentIdentity, await checkedDirectory(scope, parent))) throw new ToolError("conflict");
	signal.throwIfAborted();
	const temporary = join(parent, `.kit-local-${randomUUID()}`);
	const stage = await open(
		temporary,
		constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
		0o600,
	);
	let stageIdentity: BigIntStats | undefined;
	try {
		stageIdentity = await stage.stat(bigint);
		await stage.writeFile(bytes);
		if (original) await stage.chmod(Number(original.stats.mode & 0o777n));
		await stage.sync();

		if (original) {
			const latest = await checkedOriginal(scope, target, original.revision, signal);
			if (!latest || !sameVersion(original.stats, latest.stats)) throw new ToolError("conflict", "stale_revision");
		}
		if (
			!sameEntry(parentIdentity, await checkedDirectory(scope, parent)) ||
			!sameEntry(stageIdentity, await lstat(temporary, bigint))
		)
			throw new ToolError("conflict");
		signal.throwIfAborted();
		if (original) await rename(temporary, target);
		else await link(temporary, target);
	} finally {
		await stage.close().catch(() => undefined);
		if (stageIdentity) await discardStage(scope, temporary, stageIdentity, parentIdentity);
	}
}

export async function mutateTextFile(
	args: { path: string; expectedRevision?: string },
	{ root, writableRoots, boundRoot, signal }: ToolContext,
	contentFor: (original: string | undefined) => string,
): Promise<FileWrite> {
	if (!writableRoots.length) throw new ToolError("permission_denied");
	const scope = await openGrantedRoot(root, boundRoot);
	const { name, path } = scopedPath(scope, args.path);
	if (name === ".") throw new ToolError("not_file");
	const parent = dirname(path);
	if (!writableRoots.some((root) => relativeToRoot(resolve(scope.root, root), parent)))
		throw new ToolError("permission_denied");
	return serializedWrite(path, async () => {
		signal.throwIfAborted();
		const parentIdentity = await checkedDirectory(scope, parent);
		const original = await checkedOriginal(scope, path, args.expectedRevision, signal);
		const content = contentFor(original?.text);
		if (content.includes("\0")) throw new ToolError("not_text");
		if (Buffer.byteLength(content) > maxFileBytes) throw new ToolError("too_large");
		const bytes = Buffer.from(content);
		const diff = fileDiff(original?.text ?? "", bytes.toString("utf8"));
		await atomicWrite(scope, path, parent, parentIdentity, original, bytes, signal);
		return { path: name, revision: revisionOf(bytes), operation: original ? "update" : "create", diff };
	});
}
