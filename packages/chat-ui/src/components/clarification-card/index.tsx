import type { ClarificationCall, ClarificationResponse } from "@openagentkit/sdk/protocol";
import { type FormEvent, useId, useRef, useState } from "react";
import { ConfirmDialog } from "../confirm-dialog/index.tsx";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { clarificationFormResponse, clarificationInputClass, clarificationOptionClass } from "./form.ts";
import clarificationCardStrings, { type ClarificationCardStrings } from "./strings.ts";

function Question({
	question,
	strings,
}: {
	question: NonNullable<ClarificationCall["questions"]>[number];
	strings: ClarificationCardStrings;
}) {
	const key = `q-${question.id}`;
	const type = question.type === "multiple" ? "checkbox" : "radio";
	const [selected, setSelected] = useState<string[]>([]);
	const choices = question.options?.map((option) => ({ value: `option:${option.id}`, label: option.label })) ?? [];
	if (question.allowOther) choices.push({ value: "other", label: strings.other });
	return (
		<fieldset className="min-w-0 space-y-1">
			<legend className="mb-1 w-full font-medium break-words">
				{question.prompt}
				{question.type !== "text" && (
					<span className="ml-1 font-normal whitespace-nowrap text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
						{strings[question.type]}
					</span>
				)}
			</legend>
			{question.type === "text" ? (
				<textarea
					aria-label={question.prompt}
					name={`text-${question.id}`}
					placeholder={strings.answer}
					maxLength={2000}
					rows={2}
					className={clarificationInputClass}
				/>
			) : (
				<>
					{choices.map(({ value, label }) => (
						<label key={value} className={clarificationOptionClass}>
							<input
								className="mt-1 shrink-0 accent-[var(--kit-accent)]"
								type={type}
								name={key}
								value={value}
								checked={selected.includes(value)}
								onChange={(event) => {
									if (type === "radio") setSelected([value]);
									else
										setSelected(
											event.target.checked ? [...selected, value] : selected.filter((item) => item !== value),
										);
								}}
							/>
							<span className="min-w-0 break-words">{label}</span>
						</label>
					))}
					{selected.includes("other") && (
						<textarea
							required
							aria-label={strings.otherAnswer}
							name={`other-${question.id}`}
							placeholder={strings.otherAnswer}
							maxLength={2000}
							rows={2}
							className={clarificationInputClass}
						/>
					)}
					{type === "radio" && selected.length > 0 && (
						<button
							type="button"
							className="px-2 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] underline"
							onClick={() => setSelected([])}
						>
							{strings.clear}
						</button>
					)}
				</>
			)}
		</fieldset>
	);
}

export function ClarificationCard({
	call,
	onResponse,
	strings: override,
}: {
	call: ClarificationCall;
	onResponse: (response: ClarificationResponse) => Promise<void>;
	strings?: Partial<ClarificationCardStrings>;
}) {
	const strings = resolveStrings(clarificationCardStrings, useKitLocale(), override);
	const heading = useId();
	const [busy, setBusy] = useState(false);
	const inFlight = useRef(false);
	const [error, setError] = useState<"error" | "empty">();
	const [partial, setPartial] = useState<ClarificationResponse>();

	async function respond(response: ClarificationResponse) {
		if (inFlight.current) return;
		inFlight.current = true;
		setPartial(undefined);
		setBusy(true);
		setError(undefined);
		try {
			await onResponse(response);
			// 已受理后继续禁用，直到收到新的 Provider 待办或执行状态。
		} catch {
			inFlight.current = false;
			setBusy(false);
			setError("error");
		}
	}

	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!call.questions || inFlight.current) return;
		const response = clarificationFormResponse(call, new FormData(event.currentTarget));
		if (!response.answers.length && !response.note) return setError("empty");
		setError(undefined);
		if (call.questions.length > response.answers.length) setPartial(response);
		else void respond(response);
	}

	return (
		<form
			aria-labelledby={heading}
			onSubmit={submit}
			aria-busy={busy}
			className="flex max-h-[calc(var(--kit-viewport-height,100dvh)*0.55)] w-full min-w-0 flex-col rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[length:var(--kit-text-label)] text-[var(--kit-fg)]"
		>
			<h2 id={heading} className="shrink-0 px-4 pt-3 pb-1 font-semibold">
				{strings.title}
			</h2>
			<div className="min-h-0 min-w-0 scroll-py-2 overflow-y-auto px-4 py-2 md:max-h-[40dvh]">
				{call.questions ? (
					<fieldset
						disabled={busy}
						className="min-w-0 space-y-2 md:space-y-3 max-md:[&_textarea]:field-sizing-content max-md:[&_textarea]:min-h-10 max-md:[&_textarea]:max-h-[var(--kit-composer-pane-max-height)]"
					>
						{call.questions.map((question) => (
							<Question key={question.id} question={question} strings={strings} />
						))}
						<label className="block space-y-1 border-t border-[var(--kit-border-subtle)] pt-2 md:pt-3">
							<span className="block text-[var(--kit-fg-muted)]">{strings.note}</span>
							<textarea name="note" rows={2} maxLength={2000} className={clarificationInputClass} />
						</label>
					</fieldset>
				) : (
					<p className="text-balance">{strings.invalid}</p>
				)}
			</div>
			<div className="mx-4 shrink-0 space-y-2 border-t border-[var(--kit-border-subtle)] py-3">
				{error && (
					<p role="alert" className="text-balance text-[var(--kit-danger)]">
						{strings[error]}
					</p>
				)}
				<div className="kit-approval-actions">
					<button type="button" disabled={busy} onClick={() => void respond(clarificationFormResponse(call))}>
						{strings.skip}
					</button>
					{call.questions && (
						<button type="submit" disabled={busy} className="kit-approval-primary">
							{busy ? strings.sending : strings.submit}
						</button>
					)}
				</div>
			</div>
			{partial && (
				<ConfirmDialog
					title={strings.partialTitle}
					body={format(strings.partialBody, { count: (call.questions?.length ?? 0) - partial.answers.length })}
					confirmLabel={strings.submit}
					cancelLabel={strings.back}
					danger={false}
					onConfirm={() => void respond(partial)}
					onCancel={() => setPartial(undefined)}
				/>
			)}
		</form>
	);
}
