<script setup lang="ts">
import type { LocalToolCall } from "@openagentkit/sdk/protocol";
import type { LocalToolsState } from "@openagentkit/sdk/sessions";
import { ToolIcon } from "@openagentpack/kit-chat-ui-vue";
import { computed } from "vue";
import { useTranslation } from "../../i18n/index.ts";
import { type LocalWorkspace, localCallLabel } from "../../lib/local-tools.ts";

const props = defineProps<{
	state: LocalToolsState;
	call: LocalToolCall;
	workspace: LocalWorkspace;
	stop: () => void;
}>();
const { t } = useTranslation("chat");
const CODE =
	"min-w-0 max-h-[min(35dvh,16rem)] overflow-auto overscroll-contain rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] p-3 font-mono text-[length:var(--kit-text-caption)] whitespace-pre-wrap [overflow-wrap:anywhere]";
const requestKey = computed(() => {
	const { session_thread_id, request_event_id, call_id } = props.call;
	return JSON.stringify([session_thread_id, request_event_id, call_id]);
});
const parameters = computed(() => JSON.stringify(props.call.arguments, null, 2));
const write = computed(() => props.call.name === "kit_local_write");
const edit = computed(() => props.call.name === "kit_local_edit");
const shell = computed(() => props.call.name === "kit_local_shell");
</script>

<template>
	<section :key="requestKey" :aria-label="t('localTools.approval')" data-testid="local-tools-approval" class="grid min-w-0 gap-3 rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-3 text-[length:var(--kit-text-label)] leading-[var(--kit-leading-label)] [overflow-wrap:anywhere] sm:p-4">
		<div class="flex items-start gap-2">
			<ToolIcon :size="16" class="mt-1 shrink-0 text-[var(--kit-warning-fg)]" />
			<div class="min-w-0">
				<p class="font-semibold">{{ t("localTools.request", { name: localCallLabel(state, call.name) }) }}</p>
				<p class="text-[var(--kit-fg-muted)]">{{ t("localTools.workspace", { name: state.workspace }) }}</p>
			</div>
		</div>
		<div v-if="write || edit" class="grid min-w-0 gap-1">
			<p>{{ t(write ? "localTools.replace" : "localTools.edit") }}</p>
			<code class="text-[length:var(--kit-text-caption)]">{{ String(call.arguments.path) }}</code>
		</div>
		<pre v-if="write" tabindex="0" :class="CODE">{{ String(call.arguments.content) }}</pre>
		<div v-if="edit" class="grid min-w-0 gap-2">
			<div class="grid min-w-0 gap-1">
				<span class="text-[var(--kit-fg-muted)]">{{ t("localTools.before") }}</span>
				<pre tabindex="0" :class="CODE">{{ String(call.arguments.old_text) }}</pre>
			</div>
			<div class="grid min-w-0 gap-1">
				<span class="text-[var(--kit-fg-muted)]">{{ t("localTools.after") }}</span>
				<pre tabindex="0" :class="CODE">{{ String(call.arguments.new_text) }}</pre>
			</div>
		</div>
		<div v-if="shell" class="grid min-w-0 gap-1">
			<span class="text-[var(--kit-fg-muted)]">{{ t("localTools.command") }}</span>
			<pre tabindex="0" :class="CODE">{{ String(call.arguments.command) }}</pre>
		</div>
		<details class="kit-collapse group min-w-0" :open="!write && !edit && !shell">
			<summary class="flex min-h-8 cursor-pointer list-none items-center gap-1 text-[var(--kit-fg-muted)] hover:text-[var(--kit-fg)] [&::-webkit-details-marker]:hidden">
				<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" class="size-3.5 shrink-0 transition-transform duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] group-open:rotate-90 motion-reduce:transition-none">
					<path stroke-linecap="round" stroke-linejoin="round" d="m9 6 6 6-6 6" />
				</svg>
				{{ t("localTools.parameters") }}
			</summary>
			<div class="grid min-w-0 gap-1">
				<code class="text-[length:var(--kit-text-caption)]">{{ call.name }}</code>
				<pre tabindex="0" :class="CODE">{{ parameters }}</pre>
			</div>
		</details>
		<div class="kit-approval-actions">
			<button type="button" @click="stop">{{ t("localTools.stop") }}</button>
			<button type="button" :disabled="state.busy" data-testid="local-tools-deny" @click="workspace.controller.decide(false)">{{ t("localTools.deny") }}</button>
			<button type="button" class="kit-approval-primary" :disabled="state.busy" data-testid="local-tools-allow" @click="workspace.controller.decide(true)">{{ t("localTools.allow") }}</button>
		</div>
	</section>
</template>
