import type { LocalWorkspaceSelection, LocalWorkspaceState } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { createObservable } from "@openagentkit/sdk/state";
import { resolveServerErrorMessage } from "../i18n/server-error.ts";

type WorkspaceTarget = Parameters<KitClient["getLocalWorkspace"]>[0];
type WorkspaceClient = Pick<KitClient, "getLocalWorkspace" | "pickLocalWorkspace" | "clearLocalWorkspace">;
export type WorkspacePickKind = Parameters<WorkspaceClient["pickLocalWorkspace"]>[0]["kind"];
export type WorkspaceSnapshot = LocalWorkspaceState & { busy: boolean; error: string | null };
const empty: WorkspaceSnapshot = { available: false, selection: null, busy: false, error: null };

async function choose(
	client: WorkspaceClient,
	target: WorkspaceTarget,
	kind: WorkspacePickKind | null,
	previous: LocalWorkspaceSelection | null,
	signal: AbortSignal,
) {
	if (kind) return (await client.pickLocalWorkspace({ ...target, kind }, signal)) ?? previous;
	if (target.sessionId) await client.clearLocalWorkspace({ ...target, sessionId: target.sessionId }, signal);
	return null;
}

async function recover(
	client: WorkspaceClient,
	target: WorkspaceTarget,
	previous: WorkspaceSnapshot,
	error: unknown,
	signal: AbortSignal,
) {
	const message = resolveServerErrorMessage(error) ?? (error instanceof Error ? error.message : String(error));
	// 回执可能丢失。已建会话以服务端实际保存的选择为准。
	const latest = target.sessionId ? await client.getLocalWorkspace(target, signal).catch(() => null) : null;
	return { ...previous, ...latest, error: message, busy: false };
}

export function createWorkspacePicker(client: WorkspaceClient, agentSlug: string | null, sessionId: string | null) {
	const state = createObservable(empty);
	let current: AbortController | undefined;
	const target = agentSlug ? { agentSlug, sessionId: sessionId ?? undefined } : null;

	function dispose() {
		current?.abort();
		current = undefined;
	}

	async function load() {
		dispose();
		state.set(empty);
		if (!target) return;
		const request = new AbortController();
		current = request;
		try {
			const next = await client.getLocalWorkspace(target, request.signal);
			if (!request.signal.aborted) state.set({ ...empty, ...next });
		} catch {
			// 能力查询不可用时，普通对话仍可发送。
		}
	}

	async function change(kind: WorkspacePickKind | null) {
		const previous = state.getSnapshot();
		if (!target || !previous.available || previous.busy) return;
		const request = new AbortController();
		current = request;
		state.set({ ...previous, busy: true, error: null });
		let next: WorkspaceSnapshot;
		try {
			const selection = await choose(client, target, kind, previous.selection, request.signal);
			next = { ...previous, selection, busy: false, error: null };
		} catch (error) {
			if (request.signal.aborted) return;
			next = await recover(client, target, previous, error, request.signal);
		}
		if (!request.signal.aborted) state.set(next);
	}

	return { getSnapshot: state.getSnapshot, subscribe: state.subscribe, load, dispose, change };
}
