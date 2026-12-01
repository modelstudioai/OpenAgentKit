import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { createLocalJobsView, localJobUrl } from "../../lib/local-jobs.ts";

export function LocalJobs({ client, sessionId }: { client: KitClient; sessionId: string }) {
	const { t } = useTranslation("chat");
	const view = useMemo(() => createLocalJobsView(client, sessionId), [client, sessionId]);
	const state = useSyncExternalStore(view.subscribe, view.getSnapshot, view.getSnapshot);
	useEffect(() => view.start(), [view]);
	if (!state.jobs.length && !state.error) return null;
	return (
		<section
			className="max-h-52 overflow-auto rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] p-2 text-[length:var(--kit-text-label)]"
			aria-label={t("jobs.title")}
		>
			<strong>{t("jobs.title")}</strong>
			{state.error && <p role="alert">{t("jobs.error")}</p>}
			{state.jobs.map((job) => {
				const url = job.status === "running" && localJobUrl(job.url);
				const logs = state.logs?.job.job_id === job.job_id ? state.logs : null;
				return (
					<div key={job.job_id}>
						<div className="flex flex-wrap items-center gap-2">
							<code className="break-all">{job.command}</code>
							<span>
								{t(`jobs.status.${job.status}`)} {job.exit_code != null && `(${job.exit_code})`}
							</span>
							{url && (
								<a
									className="rounded-[var(--kit-radius-xs)] px-2 py-1 text-[var(--kit-fg)] underline disabled:opacity-50"
									href={url}
									target="_blank"
									rel="noreferrer"
								>
									{t("jobs.open")}
								</a>
							)}
							<button
								type="button"
								className="rounded-[var(--kit-radius-xs)] px-2 py-1 text-[var(--kit-fg)] underline disabled:opacity-50"
								onClick={() => void view.logs(job.job_id)}
							>
								{t("jobs.logs")}
							</button>
							{(job.status === "starting" || job.status === "running") && (
								<button
									type="button"
									className="rounded-[var(--kit-radius-xs)] px-2 py-1 text-[var(--kit-fg)] underline disabled:opacity-50"
									disabled={!!state.stopping}
									onClick={() => void view.stop(job.job_id)}
								>
									{t("jobs.stop")}
								</button>
							)}
						</div>
						{job.error_tail && !logs && <pre className="overflow-x-auto">{job.error_tail}</pre>}
						{logs && (
							<div>
								{logs.truncated && <small>{t("jobs.truncated")}</small>}
								<pre className="overflow-x-auto">
									{[logs.stdout, logs.stderr].filter(Boolean).join("\n") || t("jobs.empty")}
								</pre>
							</div>
						)}
					</div>
				);
			})}
		</section>
	);
}
