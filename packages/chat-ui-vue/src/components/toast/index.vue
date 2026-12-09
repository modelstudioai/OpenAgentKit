<script setup lang="ts">
import { cva } from "class-variance-authority";
import { ToastProvider, ToastRoot, ToastTitle, ToastViewport } from "reka-ui";
import { computed } from "vue";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import toastStrings, { type ToastStrings } from "./strings.ts";

const props = defineProps<{ message: string; strings?: Partial<ToastStrings> }>();
const emit = defineEmits<{ dismiss: [] }>();
const labels = computed(() => resolveStrings(toastStrings, useKitLocale(), props.strings));
const toast = cva(
	"pointer-events-auto flex max-w-full items-center gap-[var(--kit-space-2)] rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-[var(--kit-space-4)] py-[var(--kit-space-2)] text-[length:var(--kit-text-label)] text-[var(--kit-fg)] shadow-[var(--kit-shadow)] [animation:var(--kit-animate-overlay-in)] motion-reduce:animate-none",
);
</script>

<template>
	<ToastProvider :label="labels.notification">
		<ToastRoot data-testid="kit-toast" :class="toast()" @update:open="(open) => !open && emit('dismiss')">
			<span aria-hidden="true" class="size-[var(--kit-space-2)] shrink-0 rounded-full bg-[var(--kit-success)]" />
			<ToastTitle class="min-w-0 break-words">{{ message }}</ToastTitle>
		</ToastRoot>
		<ToastViewport
			class="pointer-events-none fixed inset-x-0 top-[var(--kit-space-4)] z-50 m-0 flex list-none justify-center px-[var(--kit-space-4)]"
			:label="labels.viewport"
		/>
	</ToastProvider>
</template>
