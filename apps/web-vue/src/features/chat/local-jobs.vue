<script setup lang="ts">
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { shallowRef, watch } from "vue";
import { useTranslation } from "../../i18n/index.ts";
import { createLocalJobsView, localJobUrl } from "../../lib/local-jobs.ts";

const props = defineProps<{ client: KitClient; sessionId: string }>();
const { t } = useTranslation("chat");
const makeView = () => createLocalJobsView(props.client, props.sessionId);
const view = shallowRef(makeView());
const state = shallowRef(view.value.getSnapshot());
watch(
	makeView,
	(next, _last, cleanup) => {
		view.value = next;
		state.value = next.getSnapshot();
		const unsubscribe = next.subscribe(() => {
			state.value = next.getSnapshot();
		});
		const detach = next.start();
		cleanup(() => {
			unsubscribe();
			detach();
		});
	},
	{ immediate: true },
);
</script>
<template>
	<section v-if="state.jobs.length || state.error" class="max-h-52 overflow-auto rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] p-2 text-[length:var(--kit-text-label)]" :aria-label="t('jobs.title')">
		<strong>{{ t("jobs.title") }}</strong>
		<p v-if="state.error" role="alert">{{ t("jobs.error") }}</p>
		<div v-for="job in state.jobs" :key="job.job_id">
			<div class="flex flex-wrap items-center gap-2">
				<code class="break-all">{{ job.command }}</code>
				<span>{{ t(`jobs.status.${job.status}`) }} {{ job.exit_code != null ? `(${job.exit_code})` : "" }}</span>
				<a v-if="job.status === 'running' && localJobUrl(job.url)" :href="localJobUrl(job.url)" class="rounded-[var(--kit-radius-xs)] px-2 py-1 text-[var(--kit-fg)] underline disabled:opacity-50" target="_blank" rel="noreferrer">{{ t("jobs.open") }}</a>
				<button type="button" class="rounded-[var(--kit-radius-xs)] px-2 py-1 text-[var(--kit-fg)] underline disabled:opacity-50" @click="view.logs(job.job_id)">{{ t("jobs.logs") }}</button>
				<button v-if="job.status === 'running' || job.status === 'starting'" type="button" :disabled="!!state.stopping" class="rounded-[var(--kit-radius-xs)] px-2 py-1 text-[var(--kit-fg)] underline disabled:opacity-50" @click="view.stop(job.job_id)">{{ t("jobs.stop") }}</button>
			</div>
			<pre v-if="job.error_tail && state.logs?.job.job_id !== job.job_id" class="overflow-x-auto">{{ job.error_tail }}</pre>
			<div v-if="state.logs && state.logs.job.job_id === job.job_id">
				<small v-if="state.logs.truncated">{{ t("jobs.truncated") }}</small>
				<pre class="overflow-x-auto">{{ [state.logs.stdout, state.logs.stderr].filter(Boolean).join("\n") || t("jobs.empty") }}</pre>
			</div>
		</div>
	</section>
</template>
