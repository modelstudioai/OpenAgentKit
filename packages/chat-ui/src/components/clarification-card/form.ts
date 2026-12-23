import type { ClarificationCall, ClarificationResponse } from "@openagentkit/sdk/protocol";

function readText(form: FormData, key: string) {
	const value = form.get(key);
	return typeof value === "string" ? value.trim() : "";
}

function readAnswer(form: FormData, questionId: string) {
	const text = readText(form, `text-${questionId}`);
	if (text) return { questionId, text };
	const selected = form.getAll(`q-${questionId}`);
	const optionIds = selected.flatMap((value) =>
		typeof value === "string" && value.startsWith("option:") ? [value.slice(7)] : [],
	);
	const other = selected.includes("other") ? readText(form, `other-${questionId}`) : "";
	if (!optionIds.length && !other) return;
	return {
		questionId,
		...(optionIds.length ? { optionIds } : {}),
		...(other ? { other } : {}),
	};
}

export function clarificationFormResponse(call: ClarificationCall, form?: FormData): ClarificationResponse {
	const identity = { request_event_id: call.request_event_id, call_id: call.call_id };
	if (!form) return { ...identity, status: "skipped", answers: [] };
	const answers = (call.questions ?? []).flatMap(({ id }) => {
		const answer = readAnswer(form, id);
		return answer ? [answer] : [];
	});
	const note = readText(form, "note");
	return { ...identity, status: "submitted", answers, ...(note ? { note } : {}) };
}

export const clarificationInputClass =
	"w-full resize-y rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg)] px-3 py-2 focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]";
export const clarificationOptionClass =
	"flex cursor-pointer items-start gap-2 rounded-[var(--kit-radius-sm)] px-2 py-1.5 hover:bg-[var(--kit-bg-subtle)] has-[:checked]:bg-[var(--kit-bg-subtle)]";
