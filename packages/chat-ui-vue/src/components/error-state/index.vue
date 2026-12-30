<script setup lang="ts">
import { computed } from "vue";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import errorStateStrings, { type ErrorStateStrings } from "./strings.ts";

const props = defineProps<{
	message: string;
	/** 提供摘要时默认仅展示一行，展开后可查看完整错误。 */
	summary?: string;
	hideHeading?: boolean;
	onRetry?: () => void;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<ErrorStateStrings>;
}>();

const strings = computed(() => resolveStrings(errorStateStrings, useKitLocale(), props.strings));
</script>

<template>
	<div v-if="summary" role="alert" class="relative min-w-0 px-2 text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]">
		<details class="kit-collapse group/error">
			<summary
				class="flex min-h-9 min-w-0 cursor-pointer list-none items-center gap-1 rounded-[var(--kit-radius-sm)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)] [&::-webkit-details-marker]:hidden"
				:class="{ 'mr-14': onRetry }"
			>
				<span class="truncate">{{ summary }}</span>
				<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="size-3 shrink-0 transition-transform duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] group-open/error:rotate-180 motion-reduce:transition-none">
					<path d="m6 9 6 6 6-6" />
				</svg>
			</summary>
			<p class="pb-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{{ message }}</p>
		</details>
		<button
			v-if="onRetry"
			type="button"
			class="absolute top-0 right-0 h-9 max-w-14 cursor-pointer truncate rounded-[var(--kit-radius-sm)] px-2 font-medium text-[var(--kit-fg)] hover:underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
			@click="onRetry"
		>
			{{ strings.retry }}
		</button>
	</div>
	<div
		v-else
		role="alert"
		class="flex min-w-0 items-start gap-3 rounded-[var(--kit-radius)] border border-[var(--kit-border-subtle)] bg-[var(--kit-bg-subtle)] p-4 text-[var(--kit-fg)]"
	>
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.5"
			stroke-linecap="round"
			class="mt-0.5 h-5 w-5 shrink-0 text-[var(--kit-danger)]"
		>
			<circle cx="12" cy="12" r="9" />
			<path d="M12 7v6m0 4h.01" />
		</svg>
		<div class="min-w-0 flex-1">
			<strong v-if="!hideHeading" class="text-[length:var(--kit-text-base)] font-medium text-[var(--kit-danger)]">
				{{ strings.heading }}
			</strong>
			<p
				:class="{ 'mt-1': !hideHeading }"
				class="whitespace-pre-wrap text-[length:var(--kit-text-label)] leading-6 text-[var(--kit-fg-muted)] [overflow-wrap:anywhere]"
			>
				{{ message }}
			</p>
			<button
				v-if="onRetry"
				type="button"
				class="mt-3 min-h-10 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 py-2 text-[length:var(--kit-text-label)] font-medium transition-colors hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
				@click="onRetry"
			>
				{{ strings.retry }}
			</button>
		</div>
	</div>
</template>
