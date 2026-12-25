<script setup lang="ts">
defineProps<{ title: string; count?: number; open: boolean; divider?: boolean }>();
const emit = defineEmits<{ toggle: [open: boolean] }>();
function toggle(event: Event) {
	emit("toggle", (event.currentTarget as HTMLDetailsElement).open);
}
</script>

<template>
	<div v-if="divider" aria-hidden="true" class="first:hidden shrink-0 border-t border-[var(--kit-border-subtle)]" />
	<details :open="open" class="kit-collapse group/aside-section min-w-0 shrink-0" @toggle="toggle">
		<summary class="flex min-h-7 min-w-0 cursor-pointer list-none items-center gap-2 rounded-[var(--kit-radius-control)] pr-2 py-0 pointer-coarse:min-h-10 select-none transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] motion-reduce:transition-none [&::-webkit-details-marker]:hidden">
			<span class="min-w-0 text-[length:var(--kit-text-base)] font-semibold leading-[var(--kit-leading-label)] text-[var(--kit-fg)] [overflow-wrap:anywhere]">{{ title }}</span>
			<span v-if="count !== undefined" class="shrink-0 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] tabular-nums">{{ count }}</span>
			<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" class="ml-auto size-3.5 shrink-0 text-[var(--kit-fg-muted)] transition-transform duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] group-open/aside-section:rotate-90 motion-reduce:transition-none">
				<path stroke-linecap="round" stroke-linejoin="round" d="m9 6 6 6-6 6" />
			</svg>
		</summary>
		<div class="mt-1 min-w-0"><slot /></div>
	</details>
</template>
