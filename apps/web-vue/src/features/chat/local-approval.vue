<script setup lang="ts">
import type { LocalToolCall } from "@openagentkit/sdk/protocol";
import type { LocalToolsState } from "@openagentkit/sdk/sessions";
import { useTranslation } from "../../i18n/index.ts";
import { type LocalWorkspace, localCallLabel } from "../../lib/local-tools.ts";

defineProps<{ state: LocalToolsState; call: LocalToolCall; workspace: LocalWorkspace; stop: () => void }>();
const { t } = useTranslation("chat");
const CODE =
	"max-h-60 overflow-auto overscroll-contain rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] p-3 font-mono text-[length:var(--kit-text-caption)] whitespace-pre-wrap [overflow-wrap:anywhere]";
</script>

<template>
	<section :aria-label="t('localTools.approval')" data-testid="local-tools-approval" class="my-2 grid min-w-0 gap-3 rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-4 [overflow-wrap:anywhere]">
		<p class="font-medium">{{ t("localTools.request", { name: localCallLabel(state, call.name) }) }}</p>
		<p class="text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]">{{ t("localTools.workspace", { name: state.workspace }) }}</p>
		<template v-if="call.name === 'kit_local_write'">
			<p>{{ t("localTools.replace") }} <code>{{ String(call.arguments.path) }}</code></p>
			<pre :class="CODE">{{ String(call.arguments.content) }}</pre>
		</template>
		<template v-if="call.name === 'kit_local_edit'">
			<p>{{ t("localTools.edit") }} <code>{{ String(call.arguments.path) }}</code></p>
			<span>{{ t("localTools.before") }}</span>
			<pre :class="CODE">{{ String(call.arguments.old_text) }}</pre>
			<span>{{ t("localTools.after") }}</span>
			<pre :class="CODE">{{ String(call.arguments.new_text) }}</pre>
		</template>
		<template v-if="call.name === 'kit_local_shell'">
			<span>{{ t("localTools.command") }}</span>
			<pre :class="CODE">{{ String(call.arguments.command) }}</pre>
		</template>
		<details class="kit-collapse" :open="!['kit_local_write', 'kit_local_edit', 'kit_local_shell'].includes(call.name)">
			<summary class="cursor-pointer">{{ t("localTools.parameters") }}</summary>
			<code>{{ call.name }}</code>
			<pre :class="CODE">{{ JSON.stringify(call.arguments, null, 2) }}</pre>
		</details>
		<div class="kit-approval-actions">
			<button type="button" @click="stop">{{ t("localTools.stop") }}</button>
			<button type="button" :disabled="state.busy" data-testid="local-tools-deny" @click="workspace.controller.decide(false)">{{ t("localTools.deny") }}</button>
			<button type="button" class="kit-approval-primary" :disabled="state.busy" data-testid="local-tools-allow" @click="workspace.controller.decide(true)">{{ t("localTools.allow") }}</button>
		</div>
	</section>
</template>
