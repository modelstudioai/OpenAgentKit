<script setup lang="ts">
import type { AgentSummary } from "@openagentkit/sdk/protocol";
import { ErrorState, Sender, Tooltip } from "@openagentpack/kit-chat-ui-vue";
import { computed, nextTick, onScopeDispose, ref, watch } from "vue";
import { useTranslation } from "../../i18n/index.ts";

const props = defineProps<{
	agents: AgentSummary[];
	loading: boolean;
	loaded: boolean;
	error: string | null;
	onRetry: () => void;
}>();
const emit = defineEmits<{ send: [agent: string, text: string]; changeAgent: [] }>();
const { t } = useTranslation("chat");
const hour = new Date().getHours();
const greetingKey =
	hour < 12 ? "newChat.greetingMorning" : hour < 18 ? "newChat.greetingAfternoon" : "newChat.greetingEvening";

/* 触发按钮（拍板稿 v4）：虚线下划线名字，悬停/展开转聚焦蓝；字号随外层欢迎文案。 */
const TRIGGER =
	"inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--kit-radius-sm)] border-0 bg-none p-0 px-1 transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:text-[var(--kit-focus)] focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-[var(--kit-focus)] aria-expanded:text-[var(--kit-focus)]";
const NAME_TEXT =
	"border-b-2 border-dotted border-current/45 pb-0.5 transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none";

const open = ref(false);
const keyword = ref("");
const selectedSlug = ref<string | null>(null);
const draft = defineModel<string>("value", { required: true });
const triggerEl = ref<HTMLButtonElement | null>(null);
const panelEl = ref<HTMLElement | null>(null);
const searchEl = ref<HTMLInputElement | null>(null);
const senderEl = ref<{ focus: () => void } | null>(null);

const hasAgents = computed(() => props.agents.length > 0);
const resolvingAgents = computed(() => props.loading && !hasAgents.value && !props.loaded);
const selected = computed(() => props.agents.find((agent) => agent.slug === selectedSlug.value) ?? null);
const filtered = computed(() => {
	const q = keyword.value.trim().toLowerCase();
	if (!q) return props.agents;
	return props.agents.filter((agent) => `${agent.display_name}${agent.description ?? ""}`.toLowerCase().includes(q));
});

/* 默认选中第一个智能体：列表到达后补默认值，不覆盖用户已选项。 */
watch(
	() => props.agents,
	([first]) => {
		if (selectedSlug.value === null && first) selectedSlug.value = first.slug;
	},
	{ immediate: true },
);

function onDocumentKey(event: KeyboardEvent) {
	if (event.key === "Escape") {
		closePanel();
		triggerEl.value?.focus();
	}
}

function onDocumentPointerDown(event: PointerEvent) {
	const target = event.target;
	if (target instanceof Node && !panelEl.value?.contains(target) && !triggerEl.value?.contains(target)) closePanel();
}

function openPanel() {
	open.value = true;
	keyword.value = "";
	nextTick(() => searchEl.value?.focus());
	document.addEventListener("keydown", onDocumentKey);
	document.addEventListener("pointerdown", onDocumentPointerDown);
}

function closePanel() {
	open.value = false;
	document.removeEventListener("keydown", onDocumentKey);
	document.removeEventListener("pointerdown", onDocumentPointerDown);
}

/** 选中即反馈：切「我是 xx」并关面板、聚焦下方输入；会话留待真正发送时创建。 */
function pick(agent: AgentSummary) {
	if (selected.value && selected.value.slug !== agent.slug) emit("changeAgent");
	selectedSlug.value = agent.slug;
	closePanel();
	senderEl.value?.focus();
}

/** 发送即进会话：首条消息交给 Shell，由聊天页建会话后自动发出。 */
function onComposerSubmit(value: string) {
	if (!selected.value) return;
	emit("send", selected.value.slug, value);
}

onScopeDispose(() => {
	document.removeEventListener("keydown", onDocumentKey);
	document.removeEventListener("pointerdown", onDocumentPointerDown);
});
</script>

<template>
	<div v-if="props.error" class="flex h-full min-w-0 items-center justify-center">
		<div class="p-6"><ErrorState :message="props.error" :on-retry="props.onRetry" /></div>
	</div>
	<div v-else class="flex h-full min-w-0 flex-col overflow-y-auto">
		<div class="relative flex min-h-0 flex-1 items-center justify-center px-4">
			<div class="w-full max-w-[40rem]">
				<h1 class="text-center text-[length:var(--kit-text-display)] font-semibold leading-[1.5]">
					{{ t(greetingKey) }}
				</h1>
				<div class="mt-2 text-center text-[length:var(--kit-text-display)] font-semibold leading-[1.5]" aria-live="polite">
					<template v-if="resolvingAgents">
						{{ t("newChat.pickPrefix") }}
						<span class="inline-flex items-center gap-1.5" role="status" data-testid="agent-selector-skeleton">
							<span class="sr-only">{{ t("common:loading") }}</span>
							<span aria-hidden="true" class="size-11.5 shrink-0 rounded-lg bg-[var(--kit-bg-subtle)] motion-safe:animate-pulse" />
							<span aria-hidden="true" class="h-7 w-28 rounded-md bg-[var(--kit-bg-subtle)] motion-safe:animate-pulse" />
						</span>
					</template>
					<template v-else
						>{{ selected ? t("newChat.mePrefix") : t("newChat.pickPrefix")
						}}<span class="relative inline-flex"
							><button
								ref="triggerEl"
								type="button"
								data-testid="agent-selector-trigger"
								aria-haspopup="listbox"
								:aria-expanded="open"
								:aria-label="t('newChat.triggerAria')"
								:class="TRIGGER"
								@click="open ? closePanel() : openPanel()"
							>
								<template v-if="selected">
									<span :class="NAME_TEXT">{{ selected.display_name }}</span>
								</template>
								<template v-else><span :class="NAME_TEXT">{{ t("newChat.pickTrigger") }}</span></template>
							</button>
							<div
								v-if="open"
								ref="panelEl"
								data-testid="agent-selector-panel"
								class="absolute top-full left-1/2 z-20 mt-4 w-96 -translate-x-1/2 rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[rgb(255_255_255_/_93%)] p-1 text-left shadow-[var(--kit-shadow)] backdrop-blur-xl [animation:var(--kit-animate-overlay-in)]"
							>
								<div v-if="hasAgents" class="flex p-2">
									<input
										ref="searchEl"
										v-model="keyword"
										type="text"
										:placeholder="t('newChat.searchPlaceholder')"
										:aria-label="t('newChat.searchAria')"
										class="peer h-9 min-w-0 flex-1 rounded-l-[var(--kit-radius)] border border-r-0 border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 text-[length:var(--kit-text-label)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none placeholder:text-[var(--kit-fg-muted)] focus:border-[var(--kit-fg-muted)] focus:outline-none"
									/>
									<button
										type="button"
										:aria-label="t('newChat.searchButtonAria')"
										class="grid h-9 w-9 shrink-0 place-items-center rounded-r-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none peer-focus:border-[var(--kit-fg-muted)] hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
									>
										<svg
											aria-hidden="true"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											stroke-width="1.5"
											class="size-4"
										>
											<circle cx="10.5" cy="10.5" r="6.5" />
											<path stroke-linecap="round" d="m16 16 4 4" />
										</svg>
									</button>
								</div>
								<p v-if="hasAgents" class="px-3 py-1.5 text-[length:var(--kit-text-caption)] leading-5 text-[var(--kit-fg-muted)]">
									{{ t("newChat.groupLabel") }}
								</p>
								<div
									v-if="filtered.length > 0"
									role="listbox"
									:aria-label="t('newChat.listAria')"
									class="flex max-h-70 flex-col gap-0.5 overflow-y-auto"
								>
									<div v-for="agent in filtered" :key="agent.slug">
										<button
											type="button"
											role="option"
											:aria-selected="selected?.slug === agent.slug"
											:data-testid="`agent-option-${agent.slug}`"
											class="flex min-h-14 w-full items-center gap-2 rounded-[var(--kit-radius-control)] py-2 pr-1 pl-3 text-left transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
											:class="selected?.slug === agent.slug ? 'bg-[#f0f7ff]' : 'hover:bg-[var(--kit-nav-active)]'"
											@click="pick(agent)"
										>
											<span class="flex min-w-0 flex-1 flex-col gap-0.5">
												<!-- 对号随名称行对齐（设计稿）：不放在整行 items-center 的层。 -->
												<span class="flex items-center gap-2">
													<span
														class="min-w-0 flex-1 truncate text-[length:var(--kit-text-label)] leading-5 font-semibold text-[var(--kit-fg)]"
														>{{ agent.display_name }}</span
													>
													<span class="grid size-5 shrink-0 place-items-center text-[var(--kit-focus)]">
														<svg
															aria-hidden="true"
															viewBox="0 0 18 18"
															fill="none"
															stroke="currentColor"
															stroke-width="1.1"
															:class="selected?.slug === agent.slug ? 'block' : 'hidden'"
														>
															<path stroke-linecap="round" stroke-linejoin="round" d="m3.4 9.6 3.6 3.6 7.6-8.4" />
														</svg>
													</span>
												</span>
												<span
													v-if="agent.description"
													class="truncate text-[length:var(--kit-text-caption)] leading-[18px] text-[var(--kit-fg-muted)]"
													>{{ agent.description }}</span
												>
											</span>
										</button>
									</div>
								</div>
								<p
									v-else
									:data-testid="hasAgents ? undefined : 'agent-selector-empty'"
									class="px-3 pt-4 pb-5 text-center text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]"
								>
									{{ t(hasAgents ? "newChat.panelEmpty" : "newChat.emptyLine") }}
								</p>
							</div>
						</span>
					</template>
				</div>
				<p class="mt-2 text-center text-[length:var(--kit-text-display)] font-semibold leading-[1.5]">
					{{ t("newChat.invite") }}
				</p>
			</div>
		</div>
		<div class="flex shrink-0 justify-center px-4 pb-6">
			<Sender
				ref="senderEl"
				variant="workspace"
				class="w-full max-w-[var(--kit-chat-width)]"
				v-model:value="draft"
				:submit-disabled="!selected"
				@submit="onComposerSubmit"
			>
				<template v-if="selected && selected.permission !== 'read'" #prefix>
					<slot name="local-tools" />
				</template>
				<template #suffix="{ components }">
					<Tooltip
						v-if="!hasAgents && !resolvingAgents"
						class-name="inline-flex cursor-not-allowed [&>button:disabled]:pointer-events-none"
					>
						<component :is="components.SendButton" />
						<template #content>{{ t("newChat.emptyLine") }}</template>
					</Tooltip>
					<component :is="components.SendButton" v-else />
				</template>
			</Sender>
		</div>
	</div>
</template>
