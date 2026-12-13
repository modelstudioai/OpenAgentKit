import type { OperationView, PlanResponse, WorkstationDraft, WorkstationDraftInput } from "@openagentkit/sdk/protocol";
import { ConfirmDialog, EmptyState } from "@openagentpack/kit-chat-ui";
import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkstationApi } from "./api.ts";
import { DraftForm } from "./draft-form.tsx";
import { useWorkstationText } from "./i18n/index.ts";
import { button, draftLabel, errorText, Problem, primary } from "./ui.tsx";
import { useWorkstationQuery } from "./use-workstation-query.ts";

type PendingPlan = { action: "publish" | "listing"; plan: PlanResponse };
type PageProps = { api: WorkstationApi; id: string; onOpenChat: (slug: string) => Promise<void> };

export function DraftPage({ api, id, onOpenChat }: PageProps) {
	const t = useWorkstationText();
	const load = useCallback((signal: AbortSignal) => api.draft(id, signal), [api, id]);
	const query = useWorkstationQuery(load);
	if (query.data) return <DraftEditor api={api} initial={query.data} onOpenChat={onOpenChat} />;
	if (query.error) return <Problem message={query.error} retry={() => void query.reload()} />;
	return <EmptyState title={t("loading")} loading />;
}

function usePublicationReport(api: WorkstationApi, draft: WorkstationDraft, update: (next: WorkstationDraft) => void) {
	const id = draft.draft_id;
	const operationId = draft.operation_id;
	const [operation, setOperation] = useState<OperationView>();
	const [error, setError] = useState("");
	useEffect(() => {
		if (!operationId) return;
		const controller = new AbortController();
		let timer: number | undefined;
		const observe = async () => {
			try {
				const [next, report] = await Promise.all([
					api.draft(id, controller.signal),
					api.operation(operationId, controller.signal),
				]);
				if (controller.signal.aborted) return;
				update(next);
				setOperation(report);
				setError("");
				if (next.status === "publishing") timer = window.setTimeout(observe, 850);
			} catch (error) {
				if (!controller.signal.aborted) setError(errorText(error));
			}
		};
		void observe();
		return () => {
			controller.abort();
			window.clearTimeout(timer);
		};
	}, [api, id, operationId, update]);
	return { operation, error, setOperation, setError };
}

function useDraftActions(api: WorkstationApi, initial: WorkstationDraft, onOpenChat: PageProps["onOpenChat"]) {
	const [draft, setDraft] = useState(initial);
	const [plan, setPlan] = useState<PendingPlan>();
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState("");
	const live = useRef(true);
	const running = useRef(false);
	const id = draft.draft_id;
	const report = usePublicationReport(api, draft, setDraft);
	useEffect(() => {
		live.current = true;
		return () => {
			live.current = false;
		};
	}, []);

	async function act(action: () => Promise<void>) {
		if (running.current) return;
		running.current = true;
		setBusy(true);
		setFailure("");
		try {
			await action();
		} catch (error) {
			if (live.current) setFailure(errorText(error));
		} finally {
			running.current = false;
			if (live.current) setBusy(false);
		}
	}

	async function applyPlan(pending: PendingPlan) {
		const input = { plan_id: pending.plan.plan_id, confirm_token: pending.plan.confirm_token };
		if (pending.action === "publish") {
			const result = await api.publish(id, input);
			setDraft((current) => ({ ...current, status: "publishing", operation_id: result.operation_id }));
			return;
		}
		const entry = await api.listAgent(id, input);
		if (live.current) await onOpenChat(entry.slug);
	}

	return {
		draft,
		plan,
		busy,
		failure: failure || report.error,
		operation: report.operation,
		openChat: (slug: string) => void act(() => onOpenChat(slug)),
		save: (input: WorkstationDraftInput) => void act(async () => setDraft(await api.save(id, input))),
		finalize: () => void act(async () => setDraft(await api.finalize(id))),
		refresh: () =>
			void act(async () => {
				const next = await api.draft(id);
				setDraft(next);
				if (next.operation_id) report.setOperation(await api.operation(next.operation_id));
				report.setError("");
			}),
		prepare: (action: PendingPlan["action"]) =>
			void act(async () => {
				const prepared = await (action === "publish" ? api.plan(id) : api.planListing(id));
				setPlan({ action, plan: prepared });
			}),
		cancel: () => setPlan(undefined),
		confirm: () => {
			if (!plan) return;
			void act(async () => {
				try {
					await applyPlan(plan);
				} catch (error) {
					// 确认请求失去响应时只读回当前阶段。后续写入由新计划保护。
					const current = await api.draft(id).catch(() => undefined);
					if (current) setDraft(current);
					throw error;
				} finally {
					setPlan(undefined);
				}
			});
		},
	};
}

function DraftEditor({ api, initial, onOpenChat }: Omit<PageProps, "id"> & { initial: WorkstationDraft }) {
	const t = useWorkstationText();
	const actions = useDraftActions(api, initial, onOpenChat);
	const { draft, plan, busy, failure, operation } = actions;
	const revision = draft.recovery_action === "replan" ? draft.base_revision : undefined;
	const agent = draft.resources.find((resource) => resource.type === "agent");
	return (
		<>
			<section className="w-full max-w-2xl space-y-5">
				<header className="space-y-1">
					<h1 className="text-[length:var(--kit-text-display)] font-semibold leading-snug">
						{draft.name ?? t("newAgent")}
					</h1>
					<p role="status" className="text-sm text-[var(--kit-fg-muted)]">
						{t(draftLabel(draft))}
					</p>
				</header>
				{failure && <Problem message={failure} />}
				{revision && (
					<DraftForm
						key={revision}
						api={api}
						draft={draft}
						revision={revision}
						busy={busy}
						save={actions.save}
						preview={() => actions.prepare("publish")}
					/>
				)}
				{operation?.error && <Problem message={operation.error} />}
				{agent && (
					<p className="break-all text-sm text-[var(--kit-fg-muted)]">
						{agent.remote_id} · v{agent.version}
					</p>
				)}
				<PublicationActions actions={actions} />
			</section>
			{plan && <ConfirmPublication api={api} actions={actions} plan={plan} version={agent?.version} />}
		</>
	);
}

function PublicationActions({ actions }: { actions: ReturnType<typeof useDraftActions> }) {
	const t = useWorkstationText();
	const { draft, busy, failure, refresh, finalize, prepare, openChat } = actions;
	const listedSlug = draft.catalog_slug;
	return (
		<div className="flex flex-wrap gap-2">
			{listedSlug && (
				<button type="button" className={primary} disabled={busy} onClick={() => openChat(listedSlug)}>
					{t("chat")}
				</button>
			)}
			{draft.status === "published" && !listedSlug && (
				<button type="button" className={primary} disabled={busy} onClick={() => prepare("listing")}>
					{t("listing")}
				</button>
			)}
			{draft.recovery_action === "finalize" && (
				<button type="button" className={button} disabled={busy} onClick={finalize}>
					{t("finalize")}
				</button>
			)}
			{(draft.operation_id || failure) && (
				<button type="button" className={button} disabled={busy} onClick={refresh}>
					{t("refresh")}
				</button>
			)}
		</div>
	);
}

function ConfirmPublication({
	api,
	actions,
	plan,
	version,
}: {
	api: WorkstationApi;
	actions: ReturnType<typeof useDraftActions>;
	plan: PendingPlan;
	version?: number;
}) {
	const t = useWorkstationText();
	const publishing = plan.action === "publish";
	return (
		<ConfirmDialog
			title={publishing ? t(api.connection === "demo" ? "publishDemo" : "publish") : t("listing")}
			body={
				publishing
					? plan.plan.diff.map((entry) => entry.summary || `${entry.action} ${entry.resource}`).join("\n")
					: `${actions.draft.name ?? ""} · v${version ?? ""}`
			}
			confirmLabel={t(publishing ? "confirmPublish" : "confirmListing")}
			danger={false}
			busy={actions.busy}
			onConfirm={actions.confirm}
			onCancel={actions.cancel}
		/>
	);
}
