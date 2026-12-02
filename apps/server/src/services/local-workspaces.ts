import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import {
	bindLocalReadWorkspace,
	type LocalFileToolCall,
	type LocalFileToolResult,
	type LocalReadWorkspace,
} from "@openagentkit/collaboration-sdk/node";
import { KitError, type LocalWorkspaceSelection } from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "../config.ts";
import type { SessionIndex } from "../store/sessions.ts";

type Api = "ma" | "agents";
export type BashDirectory = { root: string; scopeId: string; selectionId?: string };
type Target = { root: string; execute(call: LocalFileToolCall): Promise<LocalFileToolResult> };
const denied: LocalFileToolResult = {
	ok: false,
	error: { code: "permission_denied", message: "本机工作区授权已变更，请重新选择" },
};

function publicSelection(workspace: LocalReadWorkspace): LocalWorkspaceSelection {
	return { kind: workspace.kind, path: workspace.path };
}

async function bind(root: string | undefined, selection: LocalWorkspaceSelection) {
	if (!root) throw new KitError("forbidden", "当前成员没有本机目录授权");
	try {
		return await bindLocalReadWorkspace(root, selection);
	} catch {
		throw new KitError("invalid_request", "请选择授权目录内可访问的普通文件或目录");
	}
}

export function createLocalWorkspaces(
	config: Pick<ServerConfig, "maChatFileRoots" | "agentsChat">,
	index: Pick<SessionIndex, "workspace" | "setWorkspace">,
	memberActive: (id: string) => Promise<boolean>,
	stopWorkspaceBash?: (sessionId: string) => Promise<void> | undefined,
) {
	const changing = new Map<string, number>();
	function root(memberId: string, slug: string, api: Api) {
		if (api === "ma") return config.maChatFileRoots?.get(slug)?.members?.get(memberId)?.root;
		const access = config.agentsChat?.fileRoots.get(slug);
		return access?.members?.get(memberId)?.root ?? access?.shared;
	}
	async function authorizedBinding(
		sessionId: string,
		toolRoot: string,
		owner?: { slug: string; memberId: string; api: Api },
	) {
		const row = await index.workspace(sessionId);
		if (
			!row?.agent_slug ||
			(owner &&
				(row.session_api !== owner.api || row.agent_slug !== owner.slug || row.subject_id !== owner.memberId)) ||
			root(row.subject_id, row.agent_slug, row.session_api) !== toolRoot ||
			!(await memberActive(row.subject_id))
		)
			return;
		return row.local_workspace_json;
	}
	return {
		root,
		async bashDirectory(
			sessionId: string,
			toolRoot: string,
			owner: { slug: string; memberId: string },
			api: Api = "agents",
		): Promise<BashDirectory | undefined> {
			if (changing.has(sessionId)) return;
			const json = await authorizedBinding(sessionId, toolRoot, { ...owner, api });
			if (!json) return;
			const stored: LocalReadWorkspace & { selectionId?: string } = JSON.parse(json);
			if (stored.kind !== "directory") return;
			const current = await bindLocalReadWorkspace(toolRoot, stored).catch(() => undefined);
			if (!current || current.path !== stored.path || current.scopeId !== stored.scopeId || changing.has(sessionId))
				return;
			return { root: resolve(toolRoot, current.path), scopeId: current.scopeId, selectionId: stored.selectionId };
		},
		async validate(root: string, selection: LocalWorkspaceSelection) {
			return publicSelection(await bind(root, selection));
		},
		async prepare(memberId: string, slug: string, api: Api, selection: LocalWorkspaceSelection) {
			const bound = await bind(root(memberId, slug, api), selection);
			if (bound.path !== selection.path) throw new KitError("invalid_request", "请选择相对于授权目录的工作区路径");
			return JSON.stringify(bound);
		},
		async get(sessionId: string): Promise<LocalWorkspaceSelection | null> {
			const json = (await index.workspace(sessionId))?.local_workspace_json;
			return json ? publicSelection(JSON.parse(json)) : null;
		},
		async set(sessionId: string, root: string, selection: LocalWorkspaceSelection | null) {
			const bound = selection && (await bind(root, selection));
			changing.set(sessionId, (changing.get(sessionId) ?? 0) + 1);
			try {
				await stopWorkspaceBash?.(sessionId);
				await index.setWorkspace(sessionId, bound && JSON.stringify({ ...bound, selectionId: randomUUID() }));
			} finally {
				const remaining = changing.get(sessionId)! - 1;
				if (remaining) changing.set(sessionId, remaining);
				else changing.delete(sessionId);
			}
		},
		async execute(sessionId: string, tools: Target, call: LocalFileToolCall): Promise<LocalFileToolResult> {
			const json = await authorizedBinding(sessionId, tools.root);
			if (json === undefined) return denied;
			const workspace: LocalReadWorkspace | undefined = json ? JSON.parse(json) : undefined;
			const result = await tools.execute({ ...call, workspace });
			return json === (await authorizedBinding(sessionId, tools.root)) ? result : denied;
		},
	};
}
export type LocalWorkspaces = ReturnType<typeof createLocalWorkspaces>;
