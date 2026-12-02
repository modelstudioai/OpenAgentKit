import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute } from "node:path";
import { ToolError } from "../../file-tools/errors.js";
import { checkedDirectory, type FileScope, openScope, scopedPath } from "./filesystem.js";

import type { LocalReadWorkspace, WorkspacePath } from "./types.js";

export async function inspectWorkspace(root: string, selection: WorkspacePath) {
	const grant = await openScope(root);
	const target = scopedPath(grant, selection.path);
	const file = selection.kind === "file";
	const directory = file ? dirname(target.path) : target.path;
	const identity = await checkedDirectory(grant, directory);
	if (file && (!(await lstat(target.path)).isFile() || (await realpath(target.path)) !== target.path))
		throw new ToolError("out_of_scope");
	const scope = { configuredRoot: directory, root: directory, identity, parent: grant } satisfies FileScope;
	const scopeId = createHash("sha256")
		.update(
			JSON.stringify([
				grant.root,
				String(grant.identity.dev),
				String(grant.identity.ino),
				target.name,
				selection.kind,
				String(identity.dev),
				String(identity.ino),
			]),
		)
		.digest("hex");
	const bound: LocalReadWorkspace = { kind: selection.kind, path: target.name, scopeId };
	return { scope, bound, fileName: file ? basename(target.path) : undefined };
}

export async function readTarget(root: string, workspace: LocalReadWorkspace | undefined, requested: string) {
	if (!workspace) {
		const scope = await openScope(root);
		return { scope, target: scopedPath(scope, requested), singleFile: false };
	}
	const { scope, bound, fileName } = await inspectWorkspace(root, workspace);
	if (bound.scopeId !== workspace.scopeId || bound.path !== workspace.path) throw new ToolError("out_of_scope");
	let path = requested;
	if (fileName && (requested === "." || requested === bound.path)) path = fileName;
	else if (isAbsolute(requested) || requested === "~" || requested.startsWith("~/"))
		path = scopedPath(scope.parent, requested).path;
	const target = scopedPath(scope, path);
	if (fileName && target.name !== fileName) throw new ToolError("out_of_scope");
	return { scope, target, singleFile: !!fileName };
}

/** 长期目录授权也约束后续写入和 Shell，目录被替换后须重新授权。 */
export async function openGrantedRoot(root: string, grant?: LocalReadWorkspace): Promise<FileScope> {
	if (!grant) return openScope(root);
	if (grant.kind !== "directory" || grant.path !== ".") throw new ToolError("out_of_scope");
	const { scope, bound } = await inspectWorkspace(root, grant);
	if (grant.scopeId !== bound.scopeId) throw new ToolError("out_of_scope");
	return scope;
}
