import type { UseChatResult } from "@openagentkit/sdk/chat/hooks";
import type { LocalToolsState } from "@openagentkit/sdk/sessions";
import { PillButton, SearchIcon, ToolIcon, withIdentifierBreaks, XIcon } from "@openagentpack/kit-chat-ui";
import * as Dialog from "@radix-ui/react-dialog";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
	canConfigureLocalTools,
	connectionValid,
	DEFAULT_TOOLS_PORT,
	type DesktopPicker,
	enabledLocalWorkspace,
	type LocalWorkspace,
	localCallLabel,
	localDiagnostics,
	localExtensionGroups,
	localSelectionSummary,
	localToolError,
	localToolStatus,
	localToolsActive,
	localToolWaiting,
	localWorkspaceName,
	permissionMode,
	selectionAfterConnect,
	suggestedTools,
} from "../../lib/local-tools.ts";

import { ApprovalActions, LocalPermission } from "./local-permission.tsx";

const FIELD =
	"mt-1 h-10 min-w-0 w-full focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)] rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg)] px-3";
const NOTE = "text-[length:var(--kit-text-label)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)]";
const APPROVAL =
	"grid min-w-0 gap-3 rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-3 text-[length:var(--kit-text-label)] [overflow-wrap:anywhere] sm:p-4";
const PRIMARY =
	"inline-flex h-8 cursor-pointer items-center justify-center rounded-full bg-[var(--kit-accent)] px-3 text-[length:var(--kit-text-label)] font-medium whitespace-nowrap text-[var(--kit-accent-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50";
const CODE =
	"min-w-0 max-h-[min(35dvh,16rem)] overflow-auto overscroll-contain rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] p-3 font-mono text-[length:var(--kit-text-caption)] whitespace-pre-wrap [overflow-wrap:anywhere]";

function useLocalState({ controller }: LocalWorkspace) {
	return useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
}

export function useLocalChat(
	workspace: LocalWorkspace,
	sessionId: string | null,
	chat: UseChatResult,
	allowed: boolean,
	onStopFailed: () => void,
) {
	const state = useLocalState(workspace);
	const lastTurn = useRef({ sessionId, running: chat.turnRunning });
	useLayoutEffect(() => {
		const previous = lastTurn.current;
		lastTurn.current = { sessionId, running: chat.turnRunning };
		if (
			previous.sessionId === sessionId &&
			previous.running &&
			!chat.turnRunning &&
			["idle", "failed", "interrupted"].includes(chat.phase)
		) {
			workspace.controller.finishTurn();
		}
	}, [chat.phase, chat.turnRunning, sessionId, workspace]);
	const send = useRef({ sessionId, handler: chat.send, allowed });
	useLayoutEffect(() => {
		send.current = { sessionId, handler: chat.send, allowed };
		if (!allowed) workspace.disconnect();
	}, [workspace, allowed, chat.send, sessionId]);
	useEffect(() => {
		if (chat.phase !== "stopping")
			workspace.controller.refresh(chat.phase === "requires_action", chat.interruptedLocalRequests);
	}, [workspace, chat.phase, chat.interruptedLocalRequests]);
	return {
		state,
		async send(text: string, options: NonNullable<Parameters<UseChatResult["send"]>[1]> & { sessionId: string }) {
			await workspace.send(
				options.sessionId,
				async (onAcknowledged) => {
					// 绑定时可能已从草稿跳转到新会话。用提交后的 hook，不能误用旧会话闭包。
					const latest = send.current;
					if (!latest.allowed || (latest.sessionId && latest.sessionId !== options.sessionId)) {
						throw new DOMException("Conversation changed", "AbortError");
					}
					await latest.handler(text, { ...options, onAcknowledged });
				},
				options.writeTarget,
			);
		},
		async stop() {
			await workspace.controller.cancel(chat.stop).catch(onStopFailed);
		},
	};
}

export function LocalApproval({
	workspace,
	state,
	stop,
}: {
	workspace: LocalWorkspace;
	state: LocalToolsState;
	stop: () => Promise<void>;
}) {
	const { t } = useTranslation("chat");
	const call = state.pending;
	const paused = state.errorCode === "targetChanged";
	if (paused || !call)
		return (
			<div className={APPROVAL} data-testid={paused ? "local-tools-paused" : undefined}>
				<p className="flex items-start gap-2" role="status">
					<ToolIcon size={16} className="mt-1 shrink-0 text-[var(--kit-warning-fg)]" />
					{localToolWaiting(state)}
				</p>
				<div className="kit-approval-actions">
					<button type="button" onClick={() => void stop()}>
						{t("localTools.stop")}
					</button>
				</div>
			</div>
		);
	const args = call.arguments;
	const write = call.name === "kit_local_write";
	const edit = call.name === "kit_local_edit";
	return (
		<section
			aria-label={t("localTools.approval")}
			data-testid="local-tools-approval"
			key={JSON.stringify([call.request_event_id, call.call_id])}
			className={APPROVAL}
		>
			<div className="flex items-start gap-2">
				<ToolIcon size={16} className="mt-1 shrink-0 text-[var(--kit-warning-fg)]" />
				<div className="min-w-0 flex-1">
					<p className="font-semibold leading-[var(--kit-leading-label)]">
						{t("localTools.request", { name: localCallLabel(state, call.name) })}
					</p>
					<p className={NOTE}>{withIdentifierBreaks(t("localTools.workspace", { name: localWorkspaceName(state) }))}</p>
				</div>
				<button
					type="button"
					className="min-h-8 shrink-0 cursor-pointer rounded-[var(--kit-radius-sm)] px-2 text-[var(--kit-fg-muted)] hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]"
					data-testid="local-tools-stop"
					onClick={() => void stop()}
				>
					{t("localTools.stop")}
				</button>
			</div>
			{(write || edit) && (
				<div className="grid min-w-0 gap-1">
					<p className="font-medium">{t("writeTarget.localWrite")}</p>
					{permissionMode(state) !== "ask" && (
						<p className="text-[var(--kit-warning-fg)]">{t("localTools.protectedApproval")}</p>
					)}
					<p>{t(write ? "localTools.replace" : "localTools.edit")}</p>
					<code className="text-[length:var(--kit-text-caption)]">{String(args.path)}</code>
				</div>
			)}
			{write && <pre className={CODE}>{String(args.content)}</pre>}
			{edit && (
				<div className="grid min-w-0 gap-2">
					<div className="grid min-w-0 gap-1">
						<span className={NOTE}>{t("localTools.before")}</span>
						<pre className={CODE}>{String(args.old_text)}</pre>
					</div>
					<div className="grid min-w-0 gap-1">
						<span className={NOTE}>{t("localTools.after")}</span>
						<pre className={CODE}>{String(args.new_text)}</pre>
					</div>
				</div>
			)}
			{call.name === "kit_local_shell" && (
				<div className="grid min-w-0 gap-1">
					<span className={NOTE}>{t("localTools.command")}</span>
					<pre className={CODE}>{String(args.command)}</pre>
				</div>
			)}
			<details className="kit-collapse group min-w-0" open={!write && !edit && call.name !== "kit_local_shell"}>
				<summary className="flex min-h-8 cursor-pointer list-none items-center gap-1 text-[var(--kit-fg-muted)] hover:text-[var(--kit-fg)] [&::-webkit-details-marker]:hidden">
					<svg
						aria-hidden="true"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="2"
						strokeLinecap="round"
						strokeLinejoin="round"
						className="size-3.5 shrink-0 transition-transform duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] group-open:rotate-90 motion-reduce:transition-none"
					>
						<path d="m9 18 6-6-6-6" />
					</svg>
					{t("localTools.parameters")}
				</summary>
				<div className="grid min-w-0 gap-1">
					<code className="text-[length:var(--kit-text-caption)]">{call.name}</code>
					<pre className={CODE}>{JSON.stringify(args, null, 2)}</pre>
				</div>
			</details>
			<ApprovalActions workspace={workspace} state={state} />
		</section>
	);
}

function ToolSelection({
	state,
	selected,
	locked,
	busy,
	onChange,
	onPick,
}: {
	state: LocalToolsState;
	selected: string[];
	locked: boolean;
	busy: boolean;
	onChange: (ids: string[]) => void;
	onPick?: (picker: Exclude<DesktopPicker, "configure">) => void;
}) {
	const { t } = useTranslation("chat");
	const [queries, setQueries] = useState({ mcp: "", skill: "" });
	const pickers = { mcp: "mcpConfig", skill: "skillsDir" } as const;
	if (!state.tools.length && !onPick) return <p className={NOTE}>{t("localTools.empty")}</p>;
	if (!onPick && !state.tools.some((tool) => tool.kind === "mcp" || tool.kind === "skill")) return null;
	return (
		<div className="grid min-w-0 gap-4">
			{localExtensionGroups(state.tools, queries).map(({ kind, total, tools: items }) => {
				const picker = onPick && pickers[kind];
				if (!total && !picker) return null;
				const search = t(kind === "mcp" ? "localTools.searchMcp" : "localTools.searchSkill");
				const update = (value: string) => setQueries((prev) => ({ ...prev, [kind]: value }));
				return (
					<fieldset key={kind} className="min-w-0">
						<legend className="sr-only">{t(`localTools.${kind}`)}</legend>
						<div className="mb-1 flex flex-wrap items-center justify-between gap-2">
							<span aria-hidden="true" className="font-medium">
								{t(`localTools.${kind}`)}
							</span>
							{picker && (
								<PillButton chevron={false} disabled={busy} onClick={() => onPick?.(picker)}>
									{picker === "mcpConfig" ? t("localTools.mcpConfig") : t("localTools.skillsDir")}
								</PillButton>
							)}
						</div>
						{picker === "mcpConfig" && <p className={NOTE}>{t("localTools.mcpSafety")}</p>}
						{total > 0 && (
							<div className="relative mt-2 flex min-w-0 items-center">
								<SearchIcon size={16} className="pointer-events-none absolute left-3 text-[var(--kit-fg-muted)]" />
								<input
									type="search"
									data-testid={`local-tools-search-${kind}`}
									aria-label={search}
									placeholder={search}
									className="h-9 w-full min-w-0 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg)] px-9 text-[length:var(--kit-text-label)] placeholder:text-[var(--kit-fg-muted)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)] [&::-webkit-search-cancel-button]:hidden"
									value={queries[kind]}
									onChange={(e) => update(e.target.value)}
								/>
								{queries[kind] && (
									<button
										type="button"
										aria-label={t("localTools.clearSearch")}
										className="absolute right-1 grid size-7 cursor-pointer place-items-center rounded-full text-[var(--kit-fg-muted)] hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]"
										onClick={(event) => {
											event.currentTarget.parentElement?.querySelector("input")?.focus();
											update("");
										}}
									>
										<XIcon size={16} />
									</button>
								)}
							</div>
						)}
						{total > 0 && !items.length && (
							<p role="status" className={`${NOTE} py-3 text-center`}>
								{t(kind === "mcp" ? "localTools.noMcp" : "localTools.noSkill")}
							</p>
						)}
						<div className="max-h-52 overflow-y-auto">
							{items.map((item) => (
								<label
									key={item.id}
									className="mt-1 flex min-w-0 cursor-pointer items-start gap-2.5 rounded-[var(--kit-radius-sm)] px-2 py-2 transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-bg-subtle)] has-[:checked]:bg-[var(--kit-nav-active)] has-[:disabled]:cursor-not-allowed motion-reduce:transition-none"
								>
									<input
										type="checkbox"
										data-tool-id={item.id}
										className="mt-1 size-4 shrink-0 accent-[var(--kit-accent)]"
										checked={selected.includes(item.id)}
										disabled={locked}
										onChange={(event) =>
											onChange(event.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))
										}
									/>
									<span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5 sm:flex-nowrap sm:gap-x-3">
										<span className="min-w-0 font-medium sm:w-1/3 sm:shrink-0" title={item.label}>
											{withIdentifierBreaks(item.label)}
										</span>
										{item.confirmation && selected.includes(item.id) && (
											<span className="ml-auto max-w-full shrink-0 self-start rounded-[var(--kit-radius-xs)] bg-[var(--kit-surface)] px-1.5 text-center text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)] sm:order-last sm:max-w-1/3">
												{t(`localTools.${permissionMode(state)}`)}
											</span>
										)}
										<span className={`${NOTE} min-w-0 basis-full sm:flex-1`} title={item.description}>
											{item.description}
										</span>
									</span>
								</label>
							))}
						</div>
					</fieldset>
				);
			})}
		</div>
	);
}

function ConnectionFields({
	port,
	code,
	onPort,
	onCode,
}: {
	port: string;
	code: string;
	onPort: (value: string) => void;
	onCode: (value: string) => void;
}) {
	const { t } = useTranslation("chat");
	return (
		<div className="grid grid-cols-2 items-end gap-3 text-[length:var(--kit-text-label)]">
			<label className="min-w-0 font-medium">
				{t("localTools.port")}
				<input
					data-testid="local-tools-port"
					className={FIELD}
					inputMode="numeric"
					maxLength={5}
					value={port}
					onChange={(event) => onPort(event.target.value)}
				/>
			</label>
			<label className="min-w-0 font-medium">
				{t("localTools.code")}
				<input
					data-testid="local-tools-code"
					className={FIELD}
					inputMode="numeric"
					autoComplete="off"
					maxLength={8}
					value={code}
					onChange={(event) => onCode(event.target.value)}
				/>
			</label>
		</div>
	);
}

function ExtensionCount({ extensions, overLimit }: ReturnType<typeof localSelectionSummary>) {
	const { t } = useTranslation("chat");
	if (overLimit)
		return (
			<span role="alert" className="text-[var(--kit-danger)]">
				{t("localTools.overLimit")}
			</span>
		);
	if (!extensions) return null;
	return <span className={`${NOTE} mr-auto`}>{t("localTools.selected", { total: extensions })}</span>;
}

function ToolOptions({
	writeProtection,
	workspace,
	state,
	locked,
	close,
}: {
	workspace: LocalWorkspace;
	state: LocalToolsState;
	locked: boolean;
	close: () => void;
	writeProtection?: ReactNode;
}) {
	const { t } = useTranslation("chat");
	const { desktop, controller } = workspace;
	const [port, setPort] = useState(DEFAULT_TOOLS_PORT);
	const [code, setCode] = useState("");
	const [selected, setSelected] = useState(() => suggestedTools(state));

	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<"localTools.connectFailed" | "localTools.failed" | "">("");
	const busy = saving || state.busy;
	const frozen = busy || (locked && !state.awaitingConnection);
	const mounted = useRef(false);
	const summary = localSelectionSummary(state, selected);
	const saveDisabled = frozen || !selected.length || summary.overLimit;
	useLayoutEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	async function run(action: () => Promise<void>, cli = false) {
		if (saving || !mounted.current) return;
		setSaving(true);
		setError("");
		try {
			await action();
		} catch {
			setError(cli ? "localTools.connectFailed" : "localTools.failed");
		} finally {
			setSaving(false);
		}
	}
	function connect(picker?: DesktopPicker) {
		setCode("");
		void run(async () => {
			if (!(await workspace.connect(port, code, picker))) return;
			setSelected(selectionAfterConnect(controller.getSnapshot(), picker, selected));
		}, !desktop);
	}
	function save() {
		if (saveDisabled || !canSave) return;
		void run(async () => {
			await controller.enable(selected, false);
			if (mounted.current) close();
		});
	}
	const connectDisabled = busy || (!desktop && !connectionValid(port, code));
	function renderPermissions() {
		return (
			<>
				<div className="grid min-w-0 gap-1 rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] px-3 py-2">
					<p className="font-medium">
						{withIdentifierBreaks(t("localTools.workspace", { name: localWorkspaceName(state) }))}
					</p>
					{summary.builtins && (
						<p className={NOTE} data-testid="local-tools-included">
							{summary.builtins}
						</p>
					)}
				</div>
				<p className="text-[var(--kit-warning-fg)]">{t("localTools.warning")}</p>
				{state.running && (
					<p role="status">
						{t("localTools.running")} · {localCallLabel(state, state.running)}
					</p>
				)}
				{state.diagnostics.length > 0 && (
					<p className="whitespace-pre-wrap text-[var(--kit-warning-fg)]">{localDiagnostics(state)}</p>
				)}
				<ToolSelection
					state={state}
					selected={selected}
					locked={frozen}
					busy={busy}
					onChange={setSelected}
					onPick={desktop && !state.enabled ? connect : undefined}
				/>
				<div className="grid min-w-0 gap-1.5">
					<p className={NOTE} data-testid="local-tools-policy">
						{t(`localTools.${permissionMode(state)}Hint`)}
					</p>
					{permissionMode(state) !== "ask" && <p className={NOTE}>{t("localTools.changeReset")}</p>}
					{locked && !state.awaitingConnection && <p className={NOTE}>{t("localTools.locked")}</p>}
					{localToolsActive(state) && writeProtection && (
						<div className="mt-1 flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--kit-border)] pt-3">
							<span className="font-medium">{t("writeTarget.title")}</span>
							{writeProtection}
						</div>
					)}
				</div>
			</>
		);
	}
	const supported = canConfigureLocalTools(state);
	const canSave = state.connected && supported;
	const canConnect = !state.connected && supported;
	const warning = state.error || error;
	const hasFooter = state.connected || canConnect;

	function renderBody() {
		return (
			<div
				key={state.connected ? "tools" : "connection"}
				className="grid min-h-0 min-w-0 gap-3 overflow-y-auto overscroll-contain px-4 pt-1 pb-4 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] sm:px-5"
			>
				<Dialog.Description className={NOTE}>{t("localTools.intro")}</Dialog.Description>
				{supported && !warning && state.awaitingConnection && (
					<p className="text-[var(--kit-warning-fg)]">{localToolWaiting(state)}</p>
				)}
				{canSave && renderPermissions()}
				{canConnect && !desktop && (
					<div className="grid min-w-0 gap-2">
						<p>{t("localTools.cli")}</p>
						<pre className={`${CODE} select-all`} data-testid="local-tools-cli-command">
							{workspace.command(port)}
						</pre>
						<p className={NOTE}>{t("localTools.extras")}</p>
						<p className={NOTE}>{t("localTools.mcpSafety")}</p>
					</div>
				)}
				{!supported && (
					<p role="alert" className="text-[var(--kit-danger)]">
						{localToolError(state)}
					</p>
				)}
			</div>
		);
	}
	function renderFooter() {
		return (
			<div className="grid max-h-[55dvh] min-w-0 shrink-0 gap-2 overflow-y-auto overscroll-contain border-t border-[var(--kit-border)] px-4 py-3 sm:px-5 sm:py-4">
				{supported && warning && (
					<div className="flex max-h-[25dvh] min-w-0 items-start gap-2 overflow-y-auto overscroll-contain text-[length:var(--kit-text-label)]">
						<p role="alert" className="min-w-0 flex-1 text-[var(--kit-danger)]">
							{error === "localTools.connectFailed" ? t(error) : localToolError(state)}
						</p>
						{state.error && state.errorCode !== "upgradeRequired" && (
							<PillButton
								className="max-w-1/2 shrink-0"
								chevron={false}
								disabled={busy}
								onClick={() => void run(controller.retry)}
							>
								{t("localTools.retry")}
							</PillButton>
						)}
					</div>
				)}
				{canConnect ? (
					<form
						className="grid min-w-0 gap-3"
						onSubmit={(event) => {
							event.preventDefault();
							event.stopPropagation();
							if (!connectDisabled) connect();
						}}
					>
						{!desktop && <ConnectionFields port={port} code={code} onPort={setPort} onCode={setCode} />}
						<button
							type="submit"
							data-testid="local-tools-connect"
							className={`${PRIMARY} justify-self-end`}
							disabled={connectDisabled}
						>
							{t(desktop ? "localTools.choose" : "localTools.connect")}
						</button>
					</form>
				) : (
					<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
						{canSave && <ExtensionCount {...summary} />}
						<div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
							<PillButton
								className="whitespace-nowrap"
								chevron={false}
								disabled={saving}
								onClick={() => {
									workspace.disconnect();
									close();
								}}
							>
								{t("localTools.disconnect")}
							</PillButton>
							{canSave && (
								<button
									type="button"
									className={PRIMARY}
									data-testid="local-tools-enable"
									disabled={saveDisabled}
									onClick={save}
								>
									{t(state.enabled ? "localTools.save" : "localTools.enable")}
								</button>
							)}
						</div>
					</div>
				)}
			</div>
		);
	}
	return (
		<>
			{renderBody()}
			{hasFooter && renderFooter()}
		</>
	);
}

export function LocalToolsButton({
	workspace,
	locked = false,
	writeProtection,
}: {
	workspace: LocalWorkspace;
	locked?: boolean;
	writeProtection?: ReactNode;
}) {
	const { t } = useTranslation("chat");
	const state = useLocalState(workspace);
	const [open, setOpen] = useState(false);
	const status = localToolStatus(state);
	const directory = enabledLocalWorkspace(state);
	const labels = {
		unsupported: t("localTools.unsupported"),
		paused: t("localTools.paused"),
		error: t("localTools.error"),
		running: t("localTools.running"),
		approval: t("localTools.approval"),

		enabled: t("localTools.enabled"),
		connected: t("localTools.connected"),
		reconnect: t("localTools.reconnect"),
		authorize: t("localTools.authorize"),
		resend: t("localTools.resend"),
	};
	const label = [t("localTools.title"), directory, status !== "title" && labels[status]].filter(Boolean).join(" · ");
	return (
		<>
			<Dialog.Root open={open} onOpenChange={setOpen}>
				<Dialog.Trigger asChild>
					<PillButton
						data-testid="local-tools-trigger"
						className="@max-xs/composer:shrink-0! @max-xs/composer:gap-1! @max-xs/composer:px-1.5! @max-xs/composer:text-[length:var(--kit-text-caption)]!"
						aria-label={label}
						title={directory ? label : undefined}
						icon={<ToolIcon size={16} />}
						trailing={
							status === "title" ? undefined : (
								<span role="status" className={state.error ? "text-[var(--kit-danger)]" : "text-[var(--kit-accent)]"}>
									{labels[status]}
								</span>
							)
						}
					>
						<span className={status !== "title" ? "@max-sm/composer:sr-only" : undefined}>
							{t("localTools.title")}
							{directory && (
								<>
									{" "}
									·{" "}
									<bdi data-testid="local-tools-folder" className="inline-block max-w-24 truncate align-bottom">
										{directory}
									</bdi>
								</>
							)}
						</span>
					</PillButton>
				</Dialog.Trigger>
				<Dialog.Portal>
					<Dialog.Overlay className="fixed inset-0 z-50 grid grid-cols-[minmax(0,1fr)] place-items-center bg-[var(--kit-overlay)] p-3 sm:p-4 data-[state=open]:[animation:var(--kit-animate-overlay-in)]">
						<Dialog.Content className="flex max-h-[90dvh] w-full min-w-0 max-w-2xl flex-col rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg)] shadow-[var(--kit-shadow-modal)] [overflow-wrap:anywhere]">
							<div className="flex shrink-0 items-center justify-between gap-2 pt-3 pr-3 pb-2 pl-4 sm:pl-5">
								<Dialog.Title className="text-[length:var(--kit-text-heading)] font-medium">
									{t("localTools.title")}
								</Dialog.Title>
								<Dialog.Close asChild>
									<button
										type="button"
										aria-label={t("localTools.close")}
										className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-full text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
									>
										<XIcon size={20} />
									</button>
								</Dialog.Close>
							</div>
							<ToolOptions
								writeProtection={writeProtection}
								workspace={workspace}
								state={state}
								locked={locked}
								close={() => setOpen(false)}
							/>
						</Dialog.Content>
					</Dialog.Overlay>
				</Dialog.Portal>
			</Dialog.Root>
			{localToolsActive(state) && <LocalPermission workspace={workspace} locked={locked} />}
		</>
	);
}
