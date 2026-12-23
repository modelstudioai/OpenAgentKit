<script setup lang="ts">
import type { MemberUsageLimitView } from "@openagentkit/sdk/protocol";
import { ErrorState } from "@openagentpack/kit-chat-ui-vue";
import { computed, onScopeDispose } from "vue";
import { useTranslation } from "../../i18n/index.ts";
import { formatBeijingTime, usageCalendar } from "../../lib/beijing-time.ts";
import { subscribeRefreshOnFocus } from "../../lib/refresh-on-focus.ts";
import UsageLimitCard from "./usage-limit-card.vue";
import YearHeatmap from "./year-heatmap.vue";

const props = defineProps<{
	view: MemberUsageLimitView;
	loading: boolean;
	error: string | null;
}>();
const emit = defineEmits<{ reload: [] }>();
const { t } = useTranslation("usage");

const calendar = computed(() => usageCalendar(props.view));
const eventDuration = computed(() => props.view.active_seconds.incomplete !== undefined);
const dayHint = computed(() =>
	t("member.dayHint", {
		start: calendar.value.start,
		reset: formatBeijingTime(props.view.day_state.reset_at),
	}),
);
onScopeDispose(subscribeRefreshOnFocus(() => emit("reload")));

const range = computed(() => {
	const days = calendar.value.days;
	const first = days[0];
	const last = days.at(-1);
	return first && last ? t("heatmap.range", { from: first.day, to: last.day }) : "";
});
</script>

<template>
	<div class="h-full min-w-0 overflow-y-auto" data-testid="member-usage-limits">
		<div class="mx-auto w-full min-w-0 max-w-6xl space-y-6 px-4 py-6 md:px-8 md:py-8">
			<header class="flex flex-wrap items-start justify-between gap-4">
				<div class="min-w-0">
					<h1 class="text-[length:var(--kit-text-display)] font-semibold leading-snug">
						{{ t("creditsPage.title") }}
					</h1>
					<p class="mt-2 text-[length:var(--kit-text-label)] leading-relaxed text-[var(--kit-fg-muted)] [overflow-wrap:anywhere]">
						{{ t("resetLine", { month: view.month, time: formatBeijingTime(view.reset_at) }) }}
					</p>
				</div>
				<button
					type="button"
					:disabled="loading"
					class="min-h-10 shrink-0 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-4 py-2 text-[length:var(--kit-text-label)] font-medium transition-colors hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50"
					@click="emit('reload')"
				>
					{{ loading ? t("member.refreshing") : t("member.refresh") }}
				</button>
			</header>

			<ErrorState v-if="error" :message="error" :on-retry="() => emit('reload')" />

			<div class="grid gap-4 md:grid-cols-2" :class="eventDuration ? 'xl:grid-cols-4' : 'xl:grid-cols-3'">
				<UsageLimitCard
					:metric="view.day_state.tokens"
					:title="t('member.dayTitle')"
					unit="Token"
					test-id="limit-daily-tokens"
					period="day"
					:hint="dayHint"
				/>
				<UsageLimitCard
					:metric="view.tokens"
					:title="t('member.monthTokenTitle')"
					unit="Token"
					test-id="limit-tokens"
					:hint="calendar.mixedMonth ? t('member.mixedMonth', { time: calendar.cutover }) : undefined"
				/>
				<UsageLimitCard
					v-if="eventDuration"
					:metric="view.day_state.active_seconds"
					:title="t('member.dayDurationTitle')"
					:unit="t('member.unitSeconds')"
					test-id="limit-daily-active_seconds"
					period="day"
					:hint="dayHint"
				/>
				<UsageLimitCard
					:metric="view.active_seconds"
					:title="t('member.durationTitle')"
					:unit="t('member.unitSeconds')"
					test-id="limit-active_seconds"
				/>
			</div>

			<section class="min-w-0 rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-5 [overflow-wrap:anywhere] md:p-6">
				<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
					<div class="flex min-w-0 flex-wrap items-baseline gap-2">
						<h3 class="text-[length:var(--kit-text-base)] font-semibold">{{ t("member.activityTitle") }}</h3>
						<span v-if="range" class="text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">{{ range }}</span>
					</div>
					<span
						class="flex items-center gap-1 text-[length:var(--kit-text-meta)] text-[var(--kit-fg-muted)]"
					>
						{{ t("heatmap.less") }}
						<span aria-hidden="true" class="h-3 w-3 rounded-[var(--kit-radius-xs)] bg-[var(--kit-border)]" />
						<span aria-hidden="true" class="h-3 w-3 rounded-[var(--kit-radius-xs)] bg-[var(--kit-heat)]/30" />
						<span aria-hidden="true" class="h-3 w-3 rounded-[var(--kit-radius-xs)] bg-[var(--kit-heat)]/60" />
						<span aria-hidden="true" class="h-3 w-3 rounded-[var(--kit-radius-xs)] bg-[var(--kit-heat)]" />
						{{ t("heatmap.more") }}
						<span aria-hidden="true" class="h-3 w-3 rounded-[var(--kit-radius-xs)] border border-dashed border-[var(--kit-fg-muted)]" />
						{{ t("member.remainingPending") }}
					</span>
				</div>
				<YearHeatmap :days="calendar.days" />
			</section>

			<div class="space-y-2 rounded-[var(--kit-radius)] bg-[var(--kit-bg-subtle)] p-4 text-[length:var(--kit-text-caption)] leading-relaxed text-[var(--kit-fg-muted)] [overflow-wrap:anywhere] md:p-5">
				<p>{{ t("member.noteCompute") }}</p>
				<p v-if="calendar.beijing">{{ t(eventDuration ? "member.noteDurationEvents" : "member.noteEvents") }}</p>
				<p v-else>{{ t("member.noteSince", { start: formatBeijingTime(view.accounting_started_at) }) }}</p>
				<p v-if="calendar.cutover">{{ t("member.noteCutover", { time: calendar.cutover }) }}</p>
				<p>{{ t("member.noteLimits") }}</p>
				<p>{{ t(eventDuration ? "member.noteDurationCollection" : "member.noteCollection") }}</p>
				<p v-if="view.refreshed_at">{{ t("member.lastCollected", { time: formatBeijingTime(view.refreshed_at) }) }}</p>
			</div>
		</div>
	</div>
</template>
