<script setup lang="ts">
import { usePlaza } from "@openagentkit/sdk/agents/hooks-vue";
import type { PlazaCategory, PlazaEntry } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { CategoryTabs, EmptyState, ErrorState, PlazaCard, type PlazaTabId } from "@openagentpack/kit-chat-ui-vue";
import { computed, nextTick, onMounted, onUpdated, ref, watch } from "vue";
import plazaEmptyIcon from "../../../../web/src/assets/agents/agent-plaza-icon.svg";
import { useTranslation } from "../../i18n/index.ts";
import { useDebounced } from "../../lib/use-debounced.ts";
import { featureEntries, plazaCategoryName } from "./sections.ts";

const props = defineProps<{ client: KitClient }>();
const emit = defineEmits<{ open: [slug: string] }>();
const { t } = useTranslation(["plaza", "common"]);

/** 全部网格：H5 单列，md 两列，xl 三列（同包靠断点适配，不出第二套布局）。 */
const GRID = "grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3";
/** 精选一行：md 三列、3xl（≥1920px）四列（与 infra MCP 广场列表同一断点），超出部分按断点隐藏，保证永远只有一行。 */
const FEATURE_GRID = "grid min-w-0 grid-cols-1 gap-4 md:grid-cols-3 3xl:grid-cols-4";

const tab = ref<PlazaTabId>("all");
const keyword = ref("");
const trimmed = computed(() => keyword.value.trim());
const q = useDebounced(trimmed, 250);
const category = computed<PlazaCategory | undefined>(() =>
	tab.value === "all" ? undefined : (tab.value as PlazaCategory),
);
const source = computed(() => ({
	client: props.client,
	...(category.value ? { category: category.value } : {}),
	...(q.value ? { q: q.value } : {}),
}));
const { view, error, reload } = usePlaza(source);
const searching = computed(() => q.value.length > 0);
const agents = computed(() => view.value?.agents ?? []);
const localizedCategories = computed(() =>
	(view.value?.categories ?? []).map((item) => ({ ...item, name: plazaCategoryName(t, item.id) })),
);

/*
 * 精选一行固定取「首次未过滤」快照：切分类或搜索时服务端只过滤 agents，
 * featured 仍是全局序号，用过滤后的列表会挑不到条目。
 */
const baseAgents = ref<PlazaEntry[]>([]);
watch(
	[view, category, q],
	() => {
		if (view.value && !category.value && !q.value) baseAgents.value = view.value.agents;
	},
	{ immediate: true },
);
const featured = computed(() => featureEntries(baseAgents.value, view.value?.featured ?? []));

/*
 * CategoryTabs 是冻结公开面、不接受 data-testid；这里按它的渲染顺序（「全部」+ categories）
 * 给每个 tab 补 E2E 锚点，避免为了 testid 在 web 侧复制一份 tab 组件。
 */
const tabsRef = ref<HTMLElement | null>(null);
const tabIds = computed<PlazaTabId[]>(() => ["all", ...(view.value?.categories ?? []).map((entry) => entry.id)]);
function applyTabTestIds() {
	const buttons = tabsRef.value?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
	if (!buttons) return;
	tabIds.value.forEach((id, index) => {
		buttons[index]?.setAttribute("data-testid", `plaza-tab-${id}`);
	});
}
onMounted(applyTabTestIds);
onUpdated(applyTabTestIds);
watch(tabIds, () => void nextTick(applyTabTestIds), { flush: "post" });

function open(slug: string) {
	emit("open", slug);
}
</script>

<template>
	<div class="h-full min-w-0 overflow-y-auto">
		<div class="mx-auto w-full min-w-0 max-w-6xl px-4 py-6 md:px-8 md:py-8">
			<div class="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
				<div class="min-w-0">
					<h1 class="text-[length:var(--kit-text-display)] font-semibold leading-snug">{{ t("heading") }}</h1>
				</div>
				<div class="relative w-full lg:w-72 lg:shrink-0">
					<svg
						aria-hidden="true"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="1.5"
						class="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--kit-fg-muted)]"
					>
						<circle cx="10.5" cy="10.5" r="6.5" />
						<path stroke-linecap="round" d="m16 16 4 4" />
					</svg>
					<input
						v-model="keyword"
						type="search"
						:placeholder="t('searchPlaceholder')"
						:aria-label="t('searchAria')"
						data-testid="plaza-search"
						class="min-h-11 w-full min-w-0 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] py-2 pl-10 pr-3 text-[length:var(--kit-text-heading)] placeholder:text-[var(--kit-fg-muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] md:text-[length:var(--kit-text-label)]"
					/>
				</div>
			</div>

			<slot />

			<div v-if="error" class="mt-8 min-w-0 [overflow-wrap:anywhere]">
				<ErrorState :message="error" :on-retry="reload" />
			</div>
			<!-- 重取期间沿用旧快照，只有首次进入（view 为空）才展示整块 loading 占位。 -->
			<div
				v-else-if="!view"
				class="mt-8 rounded-[var(--kit-radius)] border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)] py-6"
			>
				<EmptyState :title="t('common:loading')" loading />
			</div>
			<template v-else>
				<section v-if="featured.length > 0" class="mt-8 min-w-0">
					<h2 class="mb-4 text-[length:var(--kit-text-heading)] font-semibold">{{ t("featured") }}</h2>
					<div :class="FEATURE_GRID">
						<div
							v-for="(entry, index) in featured"
							:key="entry.slug"
							:data-testid="`plaza-featured-${entry.slug}`"
							:class="[
								'min-w-0 [&>div]:h-full',
								index >= 3 ? 'hidden 3xl:block' : index >= 1 ? 'hidden md:block' : '',
							]"
						>
							<PlazaCard :entry="entry" :on-open="open" variant="feature" :cover-index="index" />
						</div>
					</div>
				</section>

				<section class="mt-8 min-w-0">
					<h2 class="mb-4 text-[length:var(--kit-text-heading)] font-semibold">
						{{ searching ? t("searchResults") : t("all") }}
					</h2>
					<div ref="tabsRef" data-testid="plaza-tabs" class="mb-4 min-w-0">
						<CategoryTabs :categories="localizedCategories" :active="tab" :on-change="(next) => (tab = next)" />
					</div>
					<div v-if="agents.length > 0" :class="GRID">
						<div
							v-for="entry in agents"
							:key="entry.slug"
							:data-testid="`plaza-card-${entry.slug}`"
							class="h-full min-w-0 [&>div]:h-full"
						>
							<PlazaCard :entry="entry" :on-open="open" />
						</div>
					</div>
					<div
						v-else
						class="rounded-[var(--kit-radius)] border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)] py-6"
					>
						<EmptyState
							:title="t('empty')"
							:class-names="{
								title: 'text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-tertiary)]',
							}"
						>
							<template #icon>
								<img :src="plazaEmptyIcon" alt="" aria-hidden="true" class="-mb-1 h-24 w-auto object-contain" />
							</template>
						</EmptyState>
					</div>
				</section>
			</template>
		</div>
	</div>
</template>
