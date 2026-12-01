import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@openagentpack/kit-chat-ui";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { createWorkspacePicker, type WorkspacePickKind, type WorkspaceSnapshot } from "../../lib/local-workspace.ts";

const action =
	"inline-flex min-h-9 items-center rounded-[var(--kit-radius-sm)] text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)] enabled:hover:bg-[var(--kit-bg-subtle)] enabled:hover:text-[var(--kit-fg)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]";

export function useWorkspacePicker(
	client: KitClient,
	member: boolean,
	selectedAgent: string | undefined,
	sessionId: string | null,
	detail: { session_id: string; agent_slug?: string } | null,
	active: { agent_slug?: string } | null,
) {
	const entry = sessionId ? (detail?.session_id === sessionId ? detail.agent_slug : active?.agent_slug) : selectedAgent;
	const workspace = useMemo(
		() => createWorkspacePicker(client, member ? (entry ?? null) : null, sessionId),
		[client, member, entry, sessionId],
	);
	const workspaceState = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot, workspace.getSnapshot);
	useEffect(() => {
		void workspace.load();
		return workspace.dispose;
	}, [workspace]);
	return { workspace, workspaceState, draftWorkspace: sessionId ? undefined : workspaceState.selection };
}

export function WorkspacePicker({
	state,
	sending,
	turnRunning,
	canSend,
	onChange,
}: {
	state: WorkspaceSnapshot;
	sending: boolean;
	turnRunning: boolean;
	canSend: boolean;
	onChange: (kind: WorkspacePickKind | null) => void;
}) {
	const { t } = useTranslation("chat");
	if (!state.available && !state.error) return null;
	const { selection } = state;
	const path = selection?.path === "." ? t("sender.workspaceRoot") : selection?.path;
	const description =
		selection?.kind === "file" ? t("sender.workspaceSelectedFile", { path }) : t("sender.workspaceDirectory", { path });
	const disabled = sending || turnRunning || !canSend || state.busy;
	return (
		<div className="flex min-w-0 flex-wrap items-center" aria-busy={state.busy}>
			{state.available && (
				<>
					<button
						type="button"
						className={`${action} min-w-0 max-w-[min(42vw,20rem)] gap-1.5 px-2`}
						disabled={disabled}
						title={selection ? description : t("sender.workspaceHint")}
						aria-label={selection ? `${t("sender.chooseWorkspace")} · ${description}` : t("sender.chooseWorkspace")}
						onClick={() => onChange("any")}
					>
						<svg
							aria-hidden="true"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							strokeLinejoin="round"
							className="size-4 shrink-0"
						>
							<path d={selection?.kind === "file" ? "M14 3H6v18h13V8z M14 3v5h5" : "M3 7V5h6l2 2h10v13H3z"} />
						</svg>
						<span className="truncate">
							{state.busy ? t("sender.workspacePicking") : (path ?? t("sender.chooseWorkspace"))}
						</span>
					</button>
					<Menu>
						<MenuTrigger asChild>
							<button
								type="button"
								aria-label={t("sender.workspaceOptions")}
								title={t("sender.workspaceOptions")}
								disabled={disabled}
								className={`${action} px-1.5`}
							>
								<svg
									aria-hidden="true"
									viewBox="0 0 16 16"
									fill="none"
									stroke="currentColor"
									strokeWidth="1.5"
									className="size-3.5"
								>
									<path d="m4 6 4 4 4-4" />
								</svg>
							</button>
						</MenuTrigger>
						<MenuContent>
							<MenuItem onSelect={() => onChange("file")}>{t("sender.workspaceFile")}</MenuItem>
							{selection && <MenuItem onSelect={() => onChange(null)}>{t("sender.workspaceClear")}</MenuItem>}
						</MenuContent>
					</Menu>
				</>
			)}
			{state.error && (
				<span role="alert" className="basis-full px-2 text-[length:var(--kit-text-caption)] text-[var(--kit-danger)]">
					{state.error}
				</span>
			)}
		</div>
	);
}
