<script setup lang="ts">
defineProps<{
	title: string;
	hint?: string;
	/** 在同一状态布局内展示加载进度，并向辅助技术播报状态。 */
	loading?: boolean;
	/**
	 * 语义类名覆盖：只开放标题。传入时整体替换默认排版类，不与默认类合并
	 * （Tailwind 同族工具类按值名排序，追加同族类无法保证覆盖顺序）；值仍取主题 token。
	 */
	classNames?: { title?: string };
}>();
</script>

<template>
	<div
		:role="loading ? 'status' : undefined"
		:aria-busy="loading || undefined"
		class="grid min-w-0 flex-1 place-items-center px-4 py-8 text-center text-[var(--kit-fg-muted)]"
	>
		<div class="mx-auto flex w-full min-w-0 max-w-lg flex-col items-center gap-3 [overflow-wrap:anywhere]">
			<span
				v-if="loading"
				aria-hidden="true"
				class="grid h-10 w-10 place-items-center rounded-full bg-[var(--kit-bg-subtle)]"
			>
				<span class="h-2 w-2 rounded-full bg-[var(--kit-fg-muted)] motion-safe:animate-pulse" />
			</span>
			<div v-else-if="$slots.icon" class="shrink-0">
				<slot name="icon" />
			</div>
			<div :class="classNames?.title ?? 'text-[length:var(--kit-text-title)] font-medium leading-snug text-[var(--kit-fg)]'">
				{{ title }}
			</div>
			<div v-if="hint" class="max-w-md text-[length:var(--kit-text-label)] leading-6">{{ hint }}</div>
		</div>
	</div>
</template>
