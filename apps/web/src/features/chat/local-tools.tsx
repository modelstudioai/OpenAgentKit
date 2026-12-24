import type { UseChatResult } from "@openagentkit/sdk/chat/hooks";
import type { LocalToolsState } from "@openagentkit/sdk/sessions";
import { ConfirmDialog, PillButton, Switch, ToolIcon, XIcon } from "@openagentpack/kit-chat-ui";
import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
	connectionValid,
	DEFAULT_TOOLS_PORT,
	type DesktopPicker,
	type LocalWorkspace,
	localCallLabel,
	localDiagnostics,
	localToolError,
	localToolInfo,
	localToolStatus,
	onAutomaticReset,
	selectionAfterConnect,
	suggestedTools,
} from "../../lib/local-tools.ts";

const FIELD = "h-10 w-full rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg)] px-3";
const NOTE = "text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]";
const PRIMARY =
	"inline-flex h-8 cursor-pointer items-center justify-center rounded-full bg-[var(--kit-accent)] px-3 text-[length:var(--kit-text-label)] font-medium whitespace-nowrap text-[var(--kit-accent-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50";
const CODE =
	"max-h-60 overflow-auto overscroll-contain rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] p-3 font-mono text-[length:var(--kit-text-caption)] whitespace-pre-wrap [overflow-wrap:anywhere]";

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
	const send = useRef({ sessionId, handler: chat.send, allowed });
	useLayoutEffect(() => {
		send.current = { sessionId, handler: chat.send, allowed };
		if (!allowed) workspace.disconnect();
	}, [workspace, allowed, chat.send, sessionId]);
	useEffect(() => {
		if (chat.phase !== "stopping")
			workspace.controller.refresh(
				chat.phase === "running" ? undefined : chat.phase === "requires_action",
				chat.interruptedLocalRequests,
			);
	}, [workspace, chat.phase, chat.interruptedLocalRequests]);
	useEffect(() => {
		// 待办可能已能通过服务端读到，而流里的 requires_action 尚未到达。
		if (chat.phase !== "running" || state.enabled || state.awaitingConnection || state.error) return;
		const timer = window.setInterval(() => workspace.controller.refresh(), 2500);
		return () => window.clearInterval(timer);
	}, [workspace, chat.phase, state.enabled, state.awaitingConnection, state.error]);
	return {
		state,
		async send(text: string, options: NonNullable<Parameters<UseChatResult["send"]>[1]> & { sessionId: string }) {
			await workspace.beforeSend(options.sessionId);
			// 绑定时可能已从草稿跳转到新会话。用提交后的 hook，不能误用旧会话闭包。
			const latest = send.current;
			if (!latest.allowed || (latest.sessionId && latest.sessionId !== options.sessionId)) {
				throw new DOMException("Conversation changed", "AbortError");
			}
			await latest.handler(text, options);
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
	openSettings,
}: {
	workspace: LocalWorkspace;
	state: LocalToolsState;
	stop: () => Promise<void>;
	openSettings: () => void;
}) {
	const { t } = useTranslation("chat");
	const call = state.pending;
	if (!call)
		return (
			<section className="my-2 grid min-w-0 gap-3 rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-4">
				<div role="status">
					<p className="font-medium">{t("localTools.waitingTitle")}</p>
					<p className={NOTE}>{t("localTools.waiting")}</p>
				</div>
				<div className="flex flex-wrap items-center justify-end gap-2">
					<PillButton chevron={false} onClick={() => void stop()}>
						{t("localTools.stop")}
					</PillButton>
					<PillButton chevron={false} onClick={openSettings}>
						{t("localTools.openSettings")}
					</PillButton>
				</div>
			</section>
		);
	const args = call.arguments;
	const computerUse = call.name === "kit_local_computer_use";
	return (
		<section
			aria-label={t("localTools.approval")}
			data-testid="local-tools-approval"
			className="my-2 grid min-w-0 gap-3 rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-4 [overflow-wrap:anywhere]"
		>
			<p className="font-medium">{t("localTools.request", { name: localCallLabel(state, call.name) })}</p>
			<p className={NOTE}>
				{computerUse ? t("localTools.computerUseTask") : t("localTools.workspace", { name: state.workspace })}
			</p>
			{call.name === "kit_local_write" && (
				<>
					<p>
						{t("localTools.replace")} <code>{String(args.path)}</code>
					</p>
					<pre className={CODE}>{String(args.content)}</pre>
				</>
			)}
			{call.name === "kit_local_edit" && (
				<>
					<p>
						{t("localTools.edit")} <code>{String(args.path)}</code>
					</p>
					<span>{t("localTools.before")}</span>
					<pre className={CODE}>{String(args.old_text)}</pre>
					<span>{t("localTools.after")}</span>
					<pre className={CODE}>{String(args.new_text)}</pre>
				</>
			)}
			{call.name === "kit_local_shell" && (
				<>
					<span>{t("localTools.command")}</span>
					<pre className={CODE}>{String(args.command)}</pre>
				</>
			)}
			{computerUse ? (
				<pre className={CODE}>{JSON.stringify(args, null, 2)}</pre>
			) : (
				<details
					className="kit-collapse"
					open={!["kit_local_write", "kit_local_edit", "kit_local_shell"].includes(call.name)}
				>
					<summary className="cursor-pointer">{t("localTools.parameters")}</summary>
					<code>{call.name}</code>
					<pre className={CODE}>{JSON.stringify(args, null, 2)}</pre>
				</details>
			)}
			<div className="kit-approval-actions">
				<button type="button" onClick={() => void stop()}>
					{t("localTools.stop")}
				</button>
				<button
					type="button"
					disabled={state.busy}
					data-testid="local-tools-deny"
					onClick={() => void workspace.controller.decide(false)}
				>
					{t("localTools.deny")}
				</button>
				<button
					type="button"
					className="kit-approval-primary"
					disabled={state.busy}
					data-testid="local-tools-allow"
					onClick={() => void workspace.controller.decide(true)}
				>
					{t(computerUse ? "localTools.computerUseRun" : "localTools.allow")}
				</button>
			</div>
		</section>
	);
}

function ToolSelection({
	state,
	selected,
	automatic,
	locked,
	busy,
	onChange,
	onPick,
}: {
	state: LocalToolsState;
	selected: string[];
	automatic: boolean;
	locked: boolean;
	busy: boolean;
	onChange: (ids: string[]) => void;
	onPick?: (picker: Exclude<DesktopPicker, "configure">) => void;
}) {
	const { t } = useTranslation("chat");
	const kinds = {
		file: t("localTools.file"),
		shell: t("localTools.shell"),
		mcp: t("localTools.mcp"),
		skill: t("localTools.skill"),
	};
	const pickers = { file: undefined, shell: undefined, mcp: "mcpConfig", skill: "skillsDir" } as const;
	if (!state.tools.length && !onPick) return <p className={NOTE}>{t("localTools.empty")}</p>;
	return (
		<div className="grid gap-3">
			{(["file", "shell", "mcp", "skill"] as const).map((kind) => {
				const items = state.tools
					.filter((item) => item.kind === kind)
					.map((item) => ({ ...item, ...localToolInfo(item) }));
				const picker = onPick && pickers[kind];
				if (!items.length && !picker) return null;
				return (
					<fieldset key={kind} className="min-w-0">
						<legend className="sr-only">{kinds[kind]}</legend>
						<div className="mb-1 flex items-center justify-between gap-2">
							<span aria-hidden="true" className="font-medium">
								{kinds[kind]}
							</span>
							{picker && (
								<PillButton chevron={false} disabled={busy} onClick={() => onPick?.(picker)}>
									{picker === "mcpConfig" ? t("localTools.mcpConfig") : t("localTools.skillsDir")}
								</PillButton>
							)}
						</div>
						{picker === "mcpConfig" && <p className={NOTE}>{t("localTools.mcpSafety")}</p>}
						{items.map((item) => (
							<label
								key={item.id}
								className="flex cursor-pointer items-center gap-3 rounded-[var(--kit-radius-sm)] py-2"
							>
								<input
									type="checkbox"
									data-tool-id={item.id}
									className="size-4 shrink-0 accent-[var(--kit-accent)]"
									checked={selected.includes(item.id)}
									disabled={locked}
									onChange={(event) =>
										onChange(event.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))
									}
								/>
								<span className="flex min-w-0 flex-1 items-baseline gap-2">
									<span className="max-w-1/2 shrink-0 truncate font-medium" title={item.label}>
										{item.label}
									</span>
									<span className={`${NOTE} min-w-0 truncate`} title={item.description}>
										{item.description}
									</span>
								</span>
								{item.confirmation && selected.includes(item.id) && (
									<span className={`shrink-0 whitespace-nowrap ${NOTE}`}>
										{t(automatic ? "localTools.automatic" : "localTools.confirm")}
									</span>
								)}
							</label>
						))}
					</fieldset>
				);
			})}
		</div>
	);
}

function ConnectionFields({
	command,
	port,
	code,
	onPort,
	onCode,
}: {
	command: string;
	port: string;
	code: string;
	onPort: (value: string) => void;
	onCode: (value: string) => void;
}) {
	const { t } = useTranslation("chat");
	return (
		<>
			<p>{t("localTools.cli")}</p>
			<pre className={`${CODE} select-all`} data-testid="local-tools-cli-command">
				{command}
			</pre>
			<p className={NOTE}>{t("localTools.extras")}</p>
			<p className={NOTE}>{t("localTools.mcpSafety")}</p>
			<div className="grid grid-cols-2 gap-3">
				<label>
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
				<label>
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
		</>
	);
}

function ToolOptions({
	workspace,
	state,
	locked,
	close,
}: {
	workspace: LocalWorkspace;
	state: LocalToolsState;
	locked: boolean;
	close: () => void;
}) {
	const { t } = useTranslation("chat");
	const { desktop, controller } = workspace;
	const [port, setPort] = useState(DEFAULT_TOOLS_PORT);
	const [code, setCode] = useState("");
	const [selected, setSelected] = useState(() => suggestedTools(state));
	const [automatic, setAutomatic] = useState(state.automatic);
	const [confirm, setConfirm] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<"localTools.connectFailed" | "localTools.failed" | "">("");
	const busy = saving || state.busy;
	const frozen = busy || (locked && !state.awaitingConnection);
	useLayoutEffect(
		() =>
			onAutomaticReset(controller, () => {
				setAutomatic(false);
				setConfirm(false);
			}),
		[controller],
	);
	async function run(action: () => Promise<void>, cli = false) {
		if (saving) return;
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
			setAutomatic(false);
			setConfirm(false);
		}, !desktop);
	}
	function save() {
		setConfirm(false);
		void run(async () => {
			await controller.enable(selected, automatic);
			close();
		});
	}
	function renderConnection() {
		return (
			<>
				{!desktop && (
					<ConnectionFields
						command={workspace.command(port)}
						port={port}
						code={code}
						onPort={setPort}
						onCode={setCode}
					/>
				)}
				<button
					type="button"
					data-testid="local-tools-connect"
					className={PRIMARY}
					disabled={busy || (!desktop && !connectionValid(port, code))}
					onClick={() => connect()}
				>
					{t(desktop ? "localTools.choose" : "localTools.connect")}
				</button>
			</>
		);
	}
	function renderPermissions() {
		return (
			<>
				<p className="font-medium">{t("localTools.workspace", { name: state.workspace })}</p>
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
					automatic={automatic}
					locked={frozen}
					busy={busy}
					onChange={setSelected}
					onPick={desktop && !state.enabled ? connect : undefined}
				/>
				<div
					className="flex items-center justify-between gap-3 border-t border-[var(--kit-border)] pt-3"
					data-testid="local-tools-automatic"
				>
					<span className="font-medium">{t("localTools.automatic")}</span>
					<Switch
						checked={automatic}
						disabled={busy || locked || !!state.error}
						aria-label={t("localTools.automatic")}
						onCheckedChange={setAutomatic}
					/>
				</div>
				<p className={NOTE}>{t("localTools.autoNote")}</p>
				<p className="text-[var(--kit-warning-fg)]">{t("localTools.warning")}</p>
				{locked && !state.awaitingConnection && <p className={NOTE}>{t("localTools.locked")}</p>}
			</>
		);
	}
	function renderActions() {
		return (
			<>
				{(error || state.error) && (
					<p role="alert" className="text-[var(--kit-danger)]">
						{error === "localTools.connectFailed" ? t(error) : localToolError(state)}
					</p>
				)}
				{state.error && state.errorCode !== "unsupported" && (
					<div className="flex justify-end">
						<PillButton chevron={false} disabled={busy} onClick={() => void run(controller.retry)}>
							{t("localTools.retry")}
						</PillButton>
					</div>
				)}
				{state.connected && (
					<div className="flex flex-wrap items-center justify-between gap-2">
						{state.errorCode !== "unsupported" && (
							<span className={NOTE}>{t("localTools.selected", { total: selected.length })}</span>
						)}
						<div className="ml-auto flex shrink-0 items-center gap-2">
							{state.errorCode !== "unsupported" && (
								<button
									type="button"
									className={PRIMARY}
									data-testid="local-tools-enable"
									disabled={frozen || !selected.length}
									onClick={() => (automatic ? setConfirm(true) : save())}
								>
									{t(state.enabled ? "localTools.save" : "localTools.enable")}
								</button>
							)}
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
						</div>
					</div>
				)}
				{confirm && state.connected && (
					<ConfirmDialog
						title={t("localTools.autoTitle")}
						body={[t("localTools.warning"), t("localTools.autoNote")].join("\n\n")}
						confirmLabel={t("localTools.autoConfirm")}
						onConfirm={save}
						onCancel={() => setConfirm(false)}
					/>
				)}
			</>
		);
	}
	if (state.errorCode === "unsupported") return renderActions();
	return (
		<>
			{state.awaitingConnection && <p className="text-[var(--kit-warning-fg)]">{t("localTools.waiting")}</p>}
			{state.connected ? renderPermissions() : renderConnection()}
			{renderActions()}
		</>
	);
}

export function LocalToolsButton({
	workspace,
	locked = false,
	stop,
	dialog,
}: {
	workspace: LocalWorkspace;
	locked?: boolean;
	stop?: () => Promise<void>;
	dialog?: { open: boolean; onOpenChange: (open: boolean) => void };
}) {
	const { t } = useTranslation("chat");
	const state = useLocalState(workspace);
	const [ownOpen, setOwnOpen] = useState(false);
	const [starting, setStarting] = useState(false);
	const [failed, setFailed] = useState(false);
	const { open, onOpenChange } = dialog ?? { open: ownOpen, onOpenChange: setOwnOpen };
	const computerUse = state.ids.includes("computer-use");
	const supportsComputerUse =
		workspace.desktop && window.kitDesktop?.role === "main" && window.kitDesktop.supportsComputerUse;
	const status = localToolStatus(state);
	const labels = {
		unsupported: t("localTools.unsupported"),
		error: t("localTools.error"),
		running: t("localTools.running"),
		approval: t("localTools.approval"),
		automatic: t("localTools.automatic"),
		enabled: t("localTools.enabled"),
		connected: t("localTools.connected"),
		reconnect: t("localTools.reconnect"),
	};
	async function toggleComputerUse(enabled: boolean) {
		setFailed(false);
		if (!enabled) {
			// 撤销本机执行先于远端中断，旧结果不会通过同一会话连接回填。
			const interrupt = state.busy || state.running || state.pending ? stop?.() : undefined;
			workspace.disconnect();
			await interrupt;
			return;
		}
		setStarting(true);
		try {
			if (await workspace.connect(DEFAULT_TOOLS_PORT, "", "computerUse")) {
				await workspace.controller.enable(["computer-use"], false);
				if (state.awaitingConnection) onOpenChange(false);
			}
		} catch {
			workspace.disconnect();
			setFailed(true);
		} finally {
			setStarting(false);
		}
	}

	return (
		<Dialog.Root open={open} onOpenChange={onOpenChange}>
			<Dialog.Trigger asChild>
				<PillButton
					data-testid="local-tools-trigger"
					aria-label={t("localTools.title")}
					icon={<ToolIcon size={16} />}
					trailing={
						status === "title" ? undefined : (
							<span role="status" className={state.error ? "text-[var(--kit-danger)]" : "text-[var(--kit-accent)]"}>
								{labels[status]}
							</span>
						)
					}
				>
					{t("localTools.title")}
				</PillButton>
			</Dialog.Trigger>
			<Dialog.Portal>
				<Dialog.Overlay className="fixed inset-0 z-50 grid place-items-center bg-[var(--kit-overlay)] p-4 data-[state=open]:[animation:var(--kit-animate-overlay-in)]">
					<Dialog.Content className="flex max-h-[85dvh] w-full min-w-0 max-w-2xl flex-col overflow-hidden rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg)] shadow-[var(--kit-shadow-modal)] [overflow-wrap:anywhere] data-[state=open]:[animation:var(--kit-animate-dialog-in)]">
						<div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--kit-border)] px-5 py-3">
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
						<div className="min-h-0 overflow-y-auto overscroll-contain">
							<div className="grid min-w-0 gap-3 px-5 py-4">
								<Dialog.Description className={NOTE}>{t("localTools.intro")}</Dialog.Description>
								{supportsComputerUse && (
									<div className="grid gap-2 border-b border-[var(--kit-border)] pb-3">
										<label className="flex items-center justify-between gap-2">
											<span className="font-medium">{t("localTools.computerUse")}</span>
											<Switch
												aria-label={t("localTools.computerUse")}
												checked={computerUse && state.enabled}
												disabled={
													starting ||
													(!computerUse && (state.busy || state.connected || (locked && !state.awaitingConnection)))
												}
												onCheckedChange={(enabled) => void toggleComputerUse(enabled)}
											/>
										</label>
										<p className={NOTE}>
											{t(
												computerUse
													? "localTools.computerUseActive"
													: state.connected
														? "localTools.computerUseRequiresDisconnect"
														: "localTools.computerUseDescription",
											)}
										</p>
										{starting && (
											<p role="status" className={NOTE}>
												{t("localTools.computerUseStarting")}
											</p>
										)}
										{failed && (
											<p role="alert" className={NOTE}>
												{t("localTools.computerUseFailed")}
											</p>
										)}
									</div>
								)}
								{!computerUse && !starting && (
									<ToolOptions workspace={workspace} state={state} locked={locked} close={() => onOpenChange(false)} />
								)}
							</div>
						</div>
					</Dialog.Content>
				</Dialog.Overlay>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
