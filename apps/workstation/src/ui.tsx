import type { WorkstationDraft } from "@openagentkit/sdk/protocol";
import { ErrorState } from "@openagentpack/kit-chat-ui";

export const button =
	"inline-flex min-h-9 cursor-pointer items-center justify-center rounded-[var(--kit-radius-control)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 py-1.5 text-[length:var(--kit-text-label)] leading-[var(--kit-leading-label)] font-medium hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50";
export const primary =
	"inline-flex min-h-9 cursor-pointer items-center justify-center rounded-[var(--kit-radius-control)] bg-[var(--kit-accent)] px-3 py-1.5 text-[length:var(--kit-text-label)] leading-[var(--kit-leading-label)] font-medium text-[var(--kit-accent-fg)] hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50";
export const input =
	"w-full rounded-[var(--kit-radius-control)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 py-2 text-[length:var(--kit-text-base)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";

export function errorText(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

export function Problem({ message, retry }: { message: string; retry?: () => void }) {
	return <ErrorState message={message} onRetry={retry} />;
}

export function draftLabel(draft: WorkstationDraft) {
	if (draft.status === "publishing") return "publishing";
	if (draft.recovery_action === "read_result") return "readResult";
	if (draft.catalog_slug) return "listed";
	if (draft.status === "published") return "pendingListing";
	if (draft.status === "failed") return "failed";
	return "unpublished";
}
