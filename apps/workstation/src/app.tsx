import { EmptyState } from "@openagentpack/kit-chat-ui";
import { type ComponentType, useMemo, useRef, useState } from "react";
import {
	brandingFromConfig,
	createAnonymousExperienceController,
	EmployeeApp,
	type EmployeePlazaProps,
	ExperiencePage,
	PlazaSection,
	PlazaView,
} from "web/experience";
import type { WorkstationApi, WorkstationBoot } from "./api.ts";
import { DraftPage } from "./draft-page.tsx";
import { useWorkstationText } from "./i18n/index.ts";
import { button, draftLabel, errorText, Problem, primary } from "./ui.tsx";
import { useWorkstationQuery } from "./use-workstation-query.ts";

export function Workstation(boot: WorkstationBoot) {
	const t = useWorkstationText();
	if (boot.api.connection === "setup") {
		return (
			<ExperiencePage>
				<EmptyState title={t("connect")} hint={t("connectHint")} />
				<p className="mt-2 text-center text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]">
					{t("demoHint")}
				</p>
			</ExperiencePage>
		);
	}
	return <ConnectedWorkstation {...boot} />;
}

function ConnectedWorkstation({ api, baseUrl, config }: WorkstationBoot) {
	const t = useWorkstationText();
	const controller = useMemo(() => createAnonymousExperienceController(baseUrl), [baseUrl]);
	const Plaza = useMemo<ComponentType<EmployeePlazaProps>>(
		() => (props) => <PersonalPlaza {...props} api={api} />,
		[api],
	);
	const branding = brandingFromConfig(config.branding, baseUrl);
	if (api.connection === "demo") branding.productName = `${branding.productName} · ${t("demo")}`;
	branding.plazaLabel = t("library");
	return <EmployeeApp controller={controller} branding={branding} plaza={Plaza} />;
}

function PersonalPlaza({ api, draftId, navigate, reloadAgents }: EmployeePlazaProps & { api: WorkstationApi }) {
	const t = useWorkstationText();
	const drafts = useWorkstationQuery(api.drafts, draftId === null);
	const [creating, setCreating] = useState(false);
	const [actionError, setActionError] = useState("");
	const creation = useRef(false);

	async function create() {
		if (creation.current) return;
		creation.current = true;
		setCreating(true);
		setActionError("");
		try {
			const draft = await api.create();
			navigate({ view: "plaza", draft: draft.draft_id });
		} catch (error) {
			setActionError(errorText(error));
		} finally {
			creation.current = false;
			setCreating(false);
		}
	}

	async function openPublished(slug: string) {
		const agents = await reloadAgents();
		if (!agents?.some((agent) => agent.slug === slug)) throw new Error(t("catalogUnavailable"));
		navigate({ view: "chat", agent: slug });
	}

	if (draftId) {
		return (
			<ExperiencePage>
				<DraftPage key={draftId} api={api} id={draftId} onOpenChat={openPublished} />
			</ExperiencePage>
		);
	}
	return (
		<PlazaView
			navigate={navigate}
			title={t("library")}
			description={t("intro")}
			empty={{ title: t("empty"), hint: t("emptyHint") }}
			actions={
				<button
					type="button"
					className={`${primary} shrink-0 self-start lg:self-auto`}
					disabled={creating}
					onClick={() => void create()}
				>
					{t("newAgent")}
				</button>
			}
			trailing={
				<>
					{actionError && <Problem message={actionError} />}
					{drafts.error && <Problem message={drafts.error} retry={() => void drafts.reload()} />}
					{drafts.data && drafts.data.length > 0 && (
						<PlazaSection title={t("drafts")}>
							<div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
								{drafts.data.map((draft) => (
									<article
										key={draft.draft_id}
										className="flex min-w-0 flex-col items-start gap-3 rounded-[var(--kit-radius)] border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)] p-4"
									>
										<h3 className="w-full [overflow-wrap:anywhere] font-semibold">{draft.name ?? t("newAgent")}</h3>
										<p className="text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]">
											{t(draftLabel(draft))}
										</p>
										<button
											type="button"
											className={`${button} mt-auto`}
											onClick={() => navigate({ view: "plaza", draft: draft.draft_id })}
										>
											{t(draft.recovery_action === "replan" ? "editDraft" : "viewDraft")}
										</button>
									</article>
								))}
							</div>
						</PlazaSection>
					)}
				</>
			}
		/>
	);
}
