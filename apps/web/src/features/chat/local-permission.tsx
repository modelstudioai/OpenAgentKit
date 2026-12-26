import type { LocalToolsState } from "@openagentkit/sdk/sessions";
import {
	ConfirmDialog,
	Menu,
	MenuContent,
	MenuItem,
	MenuLabel,
	MenuTrigger,
	PillButton,
} from "@openagentpack/kit-chat-ui";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { type LocalWorkspace, permissionMode } from "../../lib/local-tools.ts";

type Grant = "turn" | "session";
type Props = { workspace: LocalWorkspace; locked?: boolean };
const modes = ["ask", "turn", "session"] as const;

// 菜单和审批卡都先确认有效期。弹窗期间如果断开、换绑或原待办消失，撤回尚未生效的选择。
function useGrant(workspace: LocalWorkspace, state: LocalToolsState, locked = false) {
	const { t } = useTranslation("chat");
	const [choice, choose] = useState<{ mode: Grant; ids: string[]; call: LocalToolsState["pending"] }>();
	const canGrant =
		state.enabled &&
		state.connected &&
		!locked &&
		!state.busy &&
		!state.error &&
		!state.errorCode &&
		!state.awaitingConnection &&
		!state.running;
	const valid = choice && canGrant && choice.ids === state.ids && choice.call === state.pending;
	useLayoutEffect(() => {
		if (choice && !valid) choose(undefined);
	}, [choice, valid]);
	function request(mode: Grant) {
		if (canGrant) choose({ mode, ids: state.ids, call: state.pending });
	}
	function confirm() {
		choose(undefined);
		const current = workspace.controller.getSnapshot();
		if (!valid || !choice || current.ids !== choice.ids || current.pending !== choice.call) return;
		if (choice.call) void workspace.controller.decide(choice.mode, choice.call);
		else workspace.controller.setPermission(choice.mode);
	}
	const dialog = valid && choice && (
		<ConfirmDialog
			title={t(choice.mode === "turn" ? "localTools.confirmTurn" : "localTools.confirmSession")}
			body={[
				t(choice.mode === "turn" ? "localTools.turnHint" : "localTools.sessionHint"),
				t("localTools.grantScope"),
				t("localTools.warning"),
				t("localTools.protectedNote"),
			].join("\n\n")}
			confirmLabel={t(choice.mode === "turn" ? "localTools.allowTurn" : "localTools.allowSession")}
			danger={false}
			onConfirm={confirm}
			onCancel={() => choose(undefined)}
		/>
	);
	// 输入框会在滚动时缩放，确认层必须脱离该容器，以免底部按钮被裁切。
	return { request, dialog: dialog ? createPortal(dialog, document.body) : null, canGrant };
}

export function LocalPermission({ workspace, locked = false }: Props) {
	const { t } = useTranslation("chat");
	const { controller } = workspace;
	const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
	const active = permissionMode(state);
	const { request, dialog, canGrant } = useGrant(workspace, state, locked || !!state.pending);
	const label = t(`localTools.${active}`);
	return (
		<>
			<Menu>
				<MenuTrigger asChild>
					<PillButton
						data-testid="local-permission-trigger"
						aria-label={`${t("localTools.permissionTitle")} · ${label}`}
						title={label}
						className="@max-xs/composer:gap-1! @max-xs/composer:px-1.5! @max-xs/composer:text-[length:var(--kit-text-caption)]!"
					>
						<span className={active !== "ask" ? "text-[var(--kit-accent)]" : undefined}>
							{active === "session" ? (
								<>
									<span className="@max-sm/composer:hidden">{label}</span>
									<span className="hidden @max-sm/composer:inline">{t("localTools.sessionShort")}</span>
								</>
							) : (
								label
							)}
						</span>
					</PillButton>
				</MenuTrigger>
				<MenuContent
					side="top"
					align="start"
					collisionPadding={12}
					className="w-80 max-w-[calc(100vw-2*var(--kit-space-3))] max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto!"
				>
					<MenuLabel>{t("localTools.permissionTitle")}</MenuLabel>
					{modes.map((mode) => (
						<MenuItem
							key={mode}
							active={active === mode}
							disabled={mode !== "ask" && !canGrant}
							data-testid={`local-permission-${mode}`}
							textValue={t(`localTools.${mode}`)}
							className="[&_.truncate]:whitespace-normal!"
							description={t(`localTools.${mode}Hint`)}
							onSelect={() => {
								if (mode === active) return;
								if (mode === "ask") controller.setPermission(mode);
								else request(mode);
							}}
						>
							{t(`localTools.${mode}`)}
						</MenuItem>
					))}
					<MenuLabel className="whitespace-normal!">
						{t(!state.enabled ? "localTools.enableFirst" : locked ? "localTools.locked" : "localTools.protectedNote")}
					</MenuLabel>
				</MenuContent>
			</Menu>
			{dialog}
		</>
	);
}

export function ApprovalActions({ workspace, state }: { workspace: LocalWorkspace; state: LocalToolsState }) {
	const { t } = useTranslation("chat");
	const { request, dialog, canGrant } = useGrant(workspace, state);
	const call = state.pending;
	if (!call) return null;
	return (
		<>
			<div className="kit-approval-actions grid-flow-row! grid-cols-2 w-full! sm:grid-cols-4">
				<button
					type="button"
					disabled={state.busy}
					data-testid="local-tools-deny"
					onClick={() => void workspace.controller.decide(false, call)}
				>
					{t("localTools.deny")}
				</button>
				<button
					type="button"
					disabled={state.busy}
					className="kit-approval-primary"
					data-testid="local-tools-allow"
					onClick={() => void workspace.controller.decide(true, call)}
				>
					{t("localTools.allow")}
				</button>
				<button type="button" disabled={!canGrant} data-testid="local-tools-allow-turn" onClick={() => request("turn")}>
					{t("localTools.allowTurn")}
				</button>
				<button
					type="button"
					disabled={!canGrant}
					data-testid="local-tools-allow-session"
					onClick={() => request("session")}
				>
					{t("localTools.allowSession")}
				</button>
			</div>
			{dialog}
		</>
	);
}
