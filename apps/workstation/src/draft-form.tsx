import type { WorkstationDraft, WorkstationDraftInput } from "@openagentkit/sdk/protocol";
import { PillButton } from "@openagentpack/kit-chat-ui";
import { type FormEvent, useState } from "react";
import type { WorkstationApi } from "./api.ts";
import { useWorkstationText } from "./i18n/index.ts";
import { button, input, Problem, primary } from "./ui.tsx";
import { useWorkstationQuery } from "./use-workstation-query.ts";

export function DraftForm({
	api,
	draft,
	revision,
	busy,
	save,
	preview,
}: {
	api: WorkstationApi;
	draft: WorkstationDraft;
	revision: string;
	busy: boolean;
	save: (value: WorkstationDraftInput) => void;
	preview: () => void;
}) {
	const t = useWorkstationText();
	const saved = draft.configuration;
	const [name, setName] = useState(saved?.name ?? "");
	const [model, setModel] = useState(saved?.model ?? "");
	const [instructions, setInstructions] = useState(saved?.instructions ?? "");
	const [environmentId, setEnvironmentId] = useState(saved?.remote_environment_id ?? "");
	const [selecting, setSelecting] = useState(Boolean(environmentId));
	const environments = useWorkstationQuery(api.environments, selecting);
	const dirty =
		name.trim() !== saved?.name ||
		model.trim() !== saved?.model ||
		instructions !== (saved?.instructions ?? "") ||
		environmentId !== (saved?.remote_environment_id ?? "");
	const missingEnvironment =
		environmentId && !environments.data?.some((entry) => entry.environment_id === environmentId);
	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		save({
			name,
			model,
			instructions,
			base_revision: revision,
			...(environmentId ? { remote_environment_id: environmentId } : {}),
		});
	}
	return (
		<form
			onSubmit={submit}
			className="grid gap-4 rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-5"
		>
			<label className="grid gap-1.5 text-sm">
				{t("name")}
				<input
					className={input}
					required
					maxLength={60}
					value={name}
					onChange={(event) => setName(event.target.value)}
				/>
			</label>
			<label className="grid gap-1.5 text-sm">
				{t("model")}
				<input
					className={input}
					required
					maxLength={200}
					value={model}
					onChange={(event) => setModel(event.target.value)}
				/>
			</label>
			<label className="grid gap-1.5 text-sm">
				{t("instructions")}
				<textarea
					className={input}
					rows={6}
					value={instructions}
					onChange={(event) => setInstructions(event.target.value)}
				/>
			</label>
			{selecting ? (
				<label className="grid gap-1.5 text-sm">
					{t("environment")}
					<select className={input} value={environmentId} onChange={(event) => setEnvironmentId(event.target.value)}>
						<option value="">{t("defaultEnvironment")}</option>
						{missingEnvironment && <option value={environmentId}>{environmentId}</option>}
						{environments.data?.map((entry) => (
							<option key={entry.environment_id} value={entry.environment_id}>
								{entry.name}
							</option>
						))}
					</select>
				</label>
			) : (
				<PillButton className="justify-self-start" onClick={() => setSelecting(true)}>
					{t("showEnvironments")}
				</PillButton>
			)}
			{environments.error && <Problem message={environments.error} retry={() => void environments.reload()} />}
			<div className="flex flex-wrap items-center gap-2">
				<button type="submit" className={button} disabled={busy || !dirty}>
					{t("save")}
				</button>
				<button type="button" className={primary} disabled={busy || dirty} onClick={preview}>
					{t("preview")}
				</button>
				{!dirty && <span className="text-sm text-[var(--kit-fg-muted)]">{t("saved")}</span>}
			</div>
		</form>
	);
}
