import type { Inbox } from "@openagentkit/sdk/protocol";
import type { useSessionInbox } from "@openagentkit/sdk/sessions/hooks";
import { Badge, Button, Card, Textarea, Tooltip } from "@openagentpack/kit-chat-ui";
import * as Collapsible from "@radix-ui/react-collapsible";
import { ArrowUpToLine, Check, ChevronDown, CircleAlert, ListOrdered, Pencil, RefreshCw, X } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

type Queue = ReturnType<typeof useSessionInbox>;
type Item = Inbox["items"][number];
type Draft = Pick<Item, "event_id" | "text" | "version">;

function Feedback({ queue }: { queue: Queue }) {
	const { t } = useTranslation("chat");
	const retry = queue.failed && (
		<Button size="sm" variant="ghost" disabled={queue.busy} onClick={queue.refresh}>
			<RefreshCw aria-hidden="true" />
			{t("inbox.retry")}
		</Button>
	);
	const unconfirmed = queue.notice === "turnUnconfirmed";
	if (!queue.notice || (queue.failed && !unconfirmed)) return retry;
	const error = unconfirmed || queue.notice === "error" || queue.notice === "turnRunning";
	return (
		<>
			<div
				role="status"
				className={
					error ? "flex items-center gap-2 p-2 text-[length:var(--kit-text-label)] text-[var(--kit-danger)]" : "sr-only"
				}
			>
				{error && <CircleAlert aria-hidden="true" className="size-4 shrink-0" />}
				{t(`inbox.${queue.notice}` as const)}
			</div>
			{retry}
		</>
	);
}

function focusEditor(node: HTMLTextAreaElement | null) {
	node?.focus();
}

function QueueEdit({
	draft,
	update,
	conflict,
	busy,
	save,
	cancel,
}: {
	draft: Draft;
	update: (edit: Draft) => void;
	conflict: boolean;
	busy: boolean;
	save: () => void;
	cancel: () => void;
}) {
	const { t } = useTranslation("chat");
	const blocked = busy || !draft.text.trim() || conflict;
	return (
		<div className="space-y-2 px-1 py-2">
			<Textarea
				ref={focusEditor}
				rows={2}
				aria-label={t("inbox.edit")}
				aria-invalid={conflict}
				readOnly={busy}
				value={draft.text}
				maxLength={32000}
				className="max-h-32 resize-none overflow-y-auto"
				onChange={(e) => update({ ...draft, text: e.target.value })}
				onKeyDown={(e) => {
					if (e.nativeEvent.isComposing || e.keyCode === 229 || busy) return;
					if (e.key === "Escape") {
						e.preventDefault();
						cancel();
					}
					if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
						e.preventDefault();
						if (!blocked) save();
					}
				}}
			/>
			{conflict && (
				<p role="alert" className="text-[var(--kit-danger)]">
					{t("inbox.conflict")}
				</p>
			)}
			<div className="flex justify-end gap-1.5">
				<Button variant="ghost" size="sm" disabled={busy} onClick={cancel}>
					{t("inbox.cancel")}
				</Button>
				<Button size="sm" disabled={blocked} onClick={save}>
					<Check aria-hidden="true" />
					{t("inbox.save")}
				</Button>
			</div>
		</div>
	);
}

function QueueRow({
	item,
	position,
	queue,
	steerEnabled,
	edit,
	locked,
}: {
	item: Item;
	position: number;
	queue: Queue;
	steerEnabled: boolean;
	edit: () => void;
	locked: boolean;
}) {
	const { t } = useTranslation("chat");
	const text = item.text || t("inbox.attachment");
	return (
		<div className="flex min-w-0 items-center gap-1 py-0.5">
			<span
				aria-hidden="true"
				className="w-5 shrink-0 text-center text-[length:var(--kit-text-caption)] tabular-nums text-[var(--kit-fg-muted)]"
			>
				{position}
			</span>
			<Tooltip
				className="min-w-0 flex-1 truncate max-md:line-clamp-2 max-md:whitespace-normal max-md:[overflow-wrap:anywhere]"
				content={text}
				overflowOnly
			>
				{text}
			</Tooltip>
			{steerEnabled && (
				<Tooltip content={t("inbox.steerHint")}>
					<Button
						variant="ghost"
						size="sm"
						disabled={locked}
						onClick={() => void queue.submit({ action: "steer", event_id: item.event_id })}
					>
						<ArrowUpToLine aria-hidden="true" className="size-3.5" />
						{t("inbox.steer")}
					</Button>
				</Tooltip>
			)}
			{item.editable && (
				<Tooltip content={t("inbox.edit")}>
					<Button variant="ghost" size="icon-sm" aria-label={t("inbox.edit")} disabled={locked} onClick={edit}>
						<Pencil aria-hidden="true" className="size-3.5" />
					</Button>
				</Tooltip>
			)}
			<Tooltip content={t("inbox.withdraw")}>
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={t("inbox.withdraw")}
					disabled={locked}
					className="enabled:hover:bg-[var(--kit-danger-bg)]! enabled:hover:text-[var(--kit-danger)]!"
					onClick={() => void queue.submit({ action: "withdraw", event_id: item.event_id })}
				>
					<X aria-hidden="true" />
				</Button>
			</Tooltip>
		</div>
	);
}

export function InboxPanel({ queue, steerEnabled = false }: { queue: Queue; steerEnabled?: boolean }) {
	const { t } = useTranslation("chat");
	const [draft, setDraft] = useState<Draft>();
	const [collapsed, setCollapsed] = useState(false);
	const trigger = useRef<HTMLButtonElement>(null);
	const count = queue.items.length;
	const active = queue.items.find((item) => item.event_id === draft?.event_id);
	function finishEdit() {
		setDraft(undefined);
		trigger.current?.focus();
	}
	async function save() {
		if (!draft) return;
		if (
			await queue.submit({
				action: "edit",
				event_id: draft.event_id,
				text: draft.text,
				expected_version: draft.version,
			})
		)
			finishEdit();
	}
	if (!count && !draft) return <Feedback queue={queue} />;
	const editor = draft && (
		<QueueEdit
			key={draft.event_id}
			draft={draft}
			update={setDraft}
			conflict={active?.version !== draft.version}
			busy={queue.busy}
			save={save}
			cancel={finishEdit}
		/>
	);
	return (
		<Collapsible.Root
			open={!collapsed || !!draft}
			onOpenChange={(open) => {
				if (!draft) setCollapsed(!open);
			}}
			asChild
		>
			<Card role="region" aria-label={t("inbox.title")} className="w-full text-[length:var(--kit-text-label)]">
				<Collapsible.Trigger asChild>
					<Button
						ref={trigger}
						variant="ghost"
						aria-disabled={!!draft}
						className="group w-full rounded-[var(--kit-radius-card)]! px-3! text-[length:var(--kit-text-label)]! text-[var(--kit-fg)]! aria-expanded:bg-transparent!"
					>
						<ListOrdered aria-hidden="true" className="text-[var(--kit-fg-muted)]" />
						{t("inbox.title")}
						<Badge variant="secondary" className="tabular-nums">
							{count}
						</Badge>
						<ChevronDown
							aria-hidden="true"
							className="ml-auto text-[var(--kit-fg-muted)] group-data-[state=open]:rotate-180 motion-safe:transition-transform motion-safe:duration-[var(--kit-duration-fast)]"
						/>
					</Button>
				</Collapsible.Trigger>
				<Collapsible.Content className="mx-2 max-h-52 overflow-y-auto overscroll-contain border-t border-[var(--kit-border-subtle)] py-1 motion-safe:animate-[var(--kit-animate-expand)]">
					{!active && editor}
					{queue.items.map((item, i) =>
						item === active ? (
							editor
						) : (
							<QueueRow
								key={item.event_id}
								position={i + 1}
								item={item}
								queue={queue}
								steerEnabled={steerEnabled && queue.steerReady}
								locked={queue.busy || !!draft}
								edit={() => setDraft({ event_id: item.event_id, text: item.text, version: item.version })}
							/>
						),
					)}
				</Collapsible.Content>
				<Feedback queue={queue} />
			</Card>
		</Collapsible.Root>
	);
}
