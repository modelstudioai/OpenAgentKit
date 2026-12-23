<script setup lang="ts">
import type { ClarificationCall, ClarificationResponse } from "@openagentkit/sdk/protocol";
import { computed, ref, shallowRef, useId } from "vue";
import { ConfirmDialog } from "../confirm-dialog/index.ts";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { PillButton } from "../pill-button/index.ts";
import { clarificationFormResponse, clarificationInputClass, clarificationOptionClass } from "./form.ts";
import clarificationCardStrings, { type ClarificationCardStrings } from "./strings.ts";

const props = defineProps<{
	call: ClarificationCall;
	onResponse: (response: ClarificationResponse) => Promise<void>;
	strings?: Partial<ClarificationCardStrings>;
}>();
const strings = computed(() => resolveStrings(clarificationCardStrings, useKitLocale(), props.strings));
const heading = useId();
const busy = ref(false);
const error = ref<"error" | "empty">();
const partial = shallowRef<ClarificationResponse>();
const selected = ref(new Map<string, string[]>());

function select(id: string, multiple: boolean, value: string, checked: boolean) {
	const previous = selected.value.get(id) ?? [];
	selected.value.set(
		id,
		!multiple ? [value] : checked ? [...previous, value] : previous.filter((item) => item !== value),
	);
}

async function respond(response: ClarificationResponse) {
	if (busy.value) return;
	busy.value = true;
	partial.value = undefined;
	error.value = undefined;
	try {
		await props.onResponse(response);
	} catch {
		busy.value = false;
		error.value = "error";
	}
}

function submit(event: Event) {
	if (!props.call.questions || busy.value || !(event.currentTarget instanceof HTMLFormElement)) return;
	const response = clarificationFormResponse(props.call, new FormData(event.currentTarget));
	if (!response.answers.length && !response.note) {
		error.value = "empty";
		return;
	}
	error.value = undefined;
	if (props.call.questions.length > response.answers.length) partial.value = response;
	else void respond(response);
}
</script>

<template>
	<form :aria-labelledby="heading" :aria-busy="busy" class="w-full min-w-0 rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[length:var(--kit-text-label)] text-[var(--kit-fg)]" @submit.prevent="submit">
		<h2 :id="heading" class="px-4 pt-3 font-semibold">{{ strings.title }}</h2>
		<fieldset v-if="call.questions" :disabled="busy" class="max-h-[40dvh] min-w-0 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
			<fieldset v-for="question in call.questions" :key="question.id" class="min-w-0 space-y-1">
				<legend class="mb-1 w-full font-medium break-words">
					{{ question.prompt }}
					<span v-if="question.type !== 'text'" class="ml-1 font-normal whitespace-nowrap text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">{{ strings[question.type] }}</span>
				</legend>
				<textarea v-if="question.type === 'text'" :aria-label="question.prompt" :name="`text-${question.id}`" :placeholder="strings.answer" maxlength="2000" rows="2" :class="clarificationInputClass" />
				<template v-else>
					<label v-for="option in question.options" :key="option.id" :class="clarificationOptionClass">
						<input class="mt-1 shrink-0 accent-[var(--kit-accent)]" :type="question.type === 'multiple' ? 'checkbox' : 'radio'" :name="`q-${question.id}`" :value="`option:${option.id}`"
							:checked="selected.get(question.id)?.includes(`option:${option.id}`)"
							@change="select(question.id, question.type === 'multiple', `option:${option.id}`, ($event.target as HTMLInputElement).checked)" />
						<span class="min-w-0 break-words">{{ option.label }}</span>
					</label>
					<label v-if="question.allowOther" :class="clarificationOptionClass">
						<input class="mt-1 shrink-0 accent-[var(--kit-accent)]" :type="question.type === 'multiple' ? 'checkbox' : 'radio'" :name="`q-${question.id}`" value="other"
							:checked="selected.get(question.id)?.includes('other')"
							@change="select(question.id, question.type === 'multiple', 'other', ($event.target as HTMLInputElement).checked)" />
						<span class="min-w-0 break-words">{{ strings.other }}</span>
					</label>
					<textarea v-if="selected.get(question.id)?.includes('other')" required :aria-label="strings.otherAnswer" :name="`other-${question.id}`" :placeholder="strings.otherAnswer" maxlength="2000" rows="2" :class="clarificationInputClass" />
					<button v-if="question.type === 'single' && selected.get(question.id)?.length" type="button" class="px-2 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] underline" @click="selected.delete(question.id)">
						{{ strings.clear }}
					</button>
				</template>
			</fieldset>
			<label class="block space-y-1 border-t border-[var(--kit-border-subtle)] pt-3">
				<span class="block text-[var(--kit-fg-muted)]">{{ strings.note }}</span>
				<textarea name="note" rows="2" maxlength="2000" :class="clarificationInputClass" />
			</label>
		</fieldset>
		<p v-else class="px-4 py-3">{{ strings.invalid }}</p>
		<p v-if="error" role="alert" class="px-4 text-[var(--kit-danger)]">{{ strings[error] }}</p>
		<div class="flex flex-wrap justify-end gap-2 px-4 pb-3">
			<PillButton :chevron="false" :disabled="busy" @click="respond(clarificationFormResponse(call))">{{ strings.skip }}</PillButton>
			<button v-if="call.questions" type="submit" :disabled="busy" class="inline-flex h-8 items-center rounded-full bg-[var(--kit-accent)] px-3 font-medium text-[var(--kit-accent-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:opacity-50">
				{{ busy ? strings.sending : strings.submit }}
			</button>
		</div>
		<ConfirmDialog v-if="partial" :title="strings.partialTitle"
			:body="format(strings.partialBody, { count: (call.questions?.length ?? 0) - partial.answers.length })"
			:confirm-label="strings.submit" :cancel-label="strings.back" :danger="false"
			:on-confirm="() => partial && respond(partial)" :on-cancel="() => { partial = undefined; }" />
	</form>
</template>
