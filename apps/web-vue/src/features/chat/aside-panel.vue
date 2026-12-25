<script setup lang="ts">
import type { ChatMultiAgent } from "@openagentkit/sdk/chat";
import type {
	AgentMemoryStore,
	AgentSummary,
	ArtifactDescriptor,
	RemoteAgentResources,
} from "@openagentkit/sdk/protocol";
import { BookIcon, SubAgentPanel, ToolIcon, Tooltip } from "@openagentpack/kit-chat-ui-vue";
import { computed, ref, watch } from "vue";
import { useTranslation } from "../../i18n/index.ts";
import AsideArtifacts from "./aside-artifacts.vue";
import AsideName from "./aside-name.vue";
import AsideSection from "./aside-section.vue";

const props = withDefaults(
	defineProps<{
		agent: AgentSummary | null;
		resources: RemoteAgentResources | null;
		memories: AgentMemoryStore[] | null;
		artifacts: ArtifactDescriptor[];
		artifactsLoading?: boolean;
		artifactsError?: boolean;
		active?: boolean;
		multiAgent?: ChatMultiAgent;
		onArtifactOpen: (fileId: string, contentType?: string) => void;
		onArtifactDownload: (fileId: string) => void;
	}>(),
	{ active: true },
);
const emit = defineEmits<{ "artifacts-retry": [] }>();
const { t } = useTranslation("chat");
const viewport = ref<HTMLElement | null>(null);
const collapsed = defineModel<string[]>("collapsedSections", { default: () => [] });
const isOpen = (section: string) => !collapsed.value.includes(section);
function setOpen(section: string, open: boolean) {
	if (isOpen(section) === open) return;
	collapsed.value = open ? collapsed.value.filter((id) => id !== section) : [...collapsed.value, section];
}

// 子 Agent 自带分组和原生 details，仅记录整个分区的开合，不跨会话保留子任务选择。
const subAgents = ref<HTMLElement | null>(null);
watch(
	[subAgents, () => isOpen("sub-agents")],
	([node, open]) => {
		const section = node?.querySelector("details");
		if (section) section.open = open;
	},
	{ flush: "post" },
);
function toggleSubAgents(event: Event) {
	const target = event.target;
	if (target instanceof HTMLDetailsElement && target.parentElement === subAgents.value)
		setOpen("sub-agents", target.open);
}

const groups = computed(() =>
	[
		{
			id: "skills",
			title: t("aside.resources.skillsMcp"),
			items: [
				...(props.resources?.skills ?? []).map((item) => ({ ...item, kind: "skill" as const })),
				...(props.resources?.mcp_servers ?? []).map((item) => ({ ...item, kind: "mcp" as const })),
			],
		},
		{
			id: "tools",
			title: t("aside.resources.tools"),
			items: (props.resources?.tools ?? []).map((item) => ({ ...item, kind: "tool" as const })),
		},
	].filter((group) => group.items.length),
);

const description = ref<HTMLElement | null>(null);
const expanded = ref(false);
const canExpand = ref(false);
watch([() => props.agent?.slug, () => props.agent?.description], () => {
	expanded.value = false;
	canExpand.value = false;
});
watch(
	[description, () => props.agent?.description, () => isOpen("agent"), expanded, () => props.agent?.slug],
	([element, , open, full], _, cleanup) => {
		if (!element || !open || full) return;
		const measure = () => {
			if (element.clientHeight) canExpand.value = element.scrollHeight > element.clientHeight + 1;
		};
		const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
		resize?.observe(element);
		measure();
		cleanup(() => resize?.disconnect());
	},
	{ flush: "post" },
);
const TEXT_BUTTON =
	"cursor-pointer rounded-[var(--kit-radius-sm)] text-[length:var(--kit-text-caption)] font-medium text-[var(--kit-fg)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";
</script>

<template>
	<aside class="flex min-h-0 min-w-0 flex-1 flex-col">
		<div class="flex min-h-14 shrink-0 items-center gap-2 border-b border-[var(--kit-border-subtle)] px-4 md:mt-4 md:min-h-8 md:border-b-0">
			<span class="min-w-0 flex-1 truncate text-[length:var(--kit-text-heading)] font-medium leading-6">
				{{ t("header.asideTrigger") }}
			</span>
			<slot name="closeButton" />
		</div>
		<div ref="viewport" data-kit-aside-scroll="" class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-4 pb-4 md:pt-3">
			<div v-if="active" class="flex min-w-0 flex-col gap-2 text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg)]">
				<AsideSection v-if="agent" :title="t('aside.agentInfo')" :open="isOpen('agent')" @toggle="setOpen('agent', $event)">
					<div class="flex h-8 min-w-0 items-center gap-2">
						<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="size-4 shrink-0 text-[var(--kit-fg-muted)]">
							<path d="M12 8V4H8" />
							<rect x="4" y="8" width="16" height="12" rx="2" />
							<path d="M2 14h2M20 14h2M15 13v2M9 13v2" />
						</svg>
						<AsideName :name="agent.display_name" />
					</div>
					<p v-if="agent.description" ref="description" class="mt-0.5 text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)] [overflow-wrap:anywhere]" :class="{ 'line-clamp-2': !expanded }">
						{{ agent.description }}
					</p>
					<button v-if="canExpand" type="button" :class="TEXT_BUTTON" :aria-expanded="expanded" @click="expanded = !expanded">
						{{ t(expanded ? "aside.showLess" : "aside.showMore") }}
					</button>
				</AsideSection>

				<div v-if="artifactsError" role="status" class="flex min-w-0 flex-wrap items-center justify-between gap-1 py-1 text-[length:var(--kit-text-caption)] text-[var(--kit-danger)]">
					{{ t("aside.artifactsFailed") }}
					<button type="button" :class="TEXT_BUTTON" :disabled="artifactsLoading" @click="emit('artifacts-retry')">{{ t("aside.retry") }}</button>
				</div>
				<AsideSection v-if="artifacts.length" :title="t('aside.artifacts')" divider :count="artifacts.length" :open="isOpen('artifacts')" @toggle="setOpen('artifacts', $event)">
					<AsideArtifacts
						v-if="isOpen('artifacts')"
						:artifacts="artifacts"
						:viewport="viewport"
						:on-artifact-open="onArtifactOpen"
						:on-artifact-download="onArtifactDownload"
					/>
				</AsideSection>

				<div v-if="multiAgent?.threads.length" ref="subAgents" class="flex min-w-0 flex-col gap-2 first:[&>div:first-child]:hidden" @toggle.capture="toggleSubAgents">
					<SubAgentPanel :multi-agent="multiAgent" />
				</div>

				<AsideSection v-for="group in groups" :key="group.id" divider :title="group.title" :count="group.items.length" :open="isOpen(group.id)" @toggle="setOpen(group.id, $event)">
					<ul>
						<li v-for="item in group.items" :key="`${item.kind}:${item.name}`" class="flex min-h-8 min-w-0 items-center gap-2 py-0.5">
							<BookIcon v-if="item.kind === 'skill'" :size="16" class="shrink-0 text-[var(--kit-fg-muted)]" />
							<ToolIcon v-else-if="item.kind === 'tool'" :size="16" class="shrink-0 text-[var(--kit-fg-muted)]" />
							<svg v-else aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" class="size-4 shrink-0 text-[var(--kit-fg-muted)]">
								<path stroke-linecap="round" stroke-linejoin="round" d="M9 7V2.5M15 7V2.5M7 7h10v5.5a5 5 0 0 1-5 5 5 5 0 0 1-5-5zM12 17.5v4" />
							</svg>
							<AsideName :name="item.name" />
							<span v-if="item.permission" class="ml-auto max-w-1/2 shrink-0 text-right text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
								{{ item.permission === "allow" ? t("aside.permissions.allow") : t("aside.permissions.ask") }}
							</span>
						</li>
					</ul>
				</AsideSection>

				<AsideSection v-if="memories?.length" divider :title="t('aside.resources.memory')" :count="memories.length" :open="isOpen('memory')" @toggle="setOpen('memory', $event)">
					<ul class="flex min-w-0 flex-col gap-3">
						<li v-for="store in memories" :key="store.name" class="min-w-0 [overflow-wrap:anywhere]">
							<div>{{ store.name }}</div>
							<Tooltip v-if="store.description" side="left" class-name="mt-0.5 block truncate text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]" overflow-only>
								{{ store.description }}
								<template #content>{{ store.description }}</template>
							</Tooltip>
						</li>
					</ul>
				</AsideSection>
			</div>
		</div>
	</aside>
</template>
