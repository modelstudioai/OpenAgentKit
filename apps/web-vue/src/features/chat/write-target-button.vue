<script setup lang="ts">
import type { WriteTarget } from "@openagentkit/sdk/protocol";
import { PillButton } from "@openagentpack/kit-chat-ui-vue";
import {
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogOverlay,
	DialogPortal,
	DialogRoot,
	DialogTitle,
	DialogTrigger,
} from "reka-ui";
import { computed, ref, useId } from "vue";
import { useTranslation } from "../../i18n/index.ts";
import { parseWriteTarget, type WriteMode, writeModeLabels, writeModes } from "../../lib/local-tools.ts";

const props = defineProps<{ locked?: boolean; preview?: WriteTarget }>();
const value = defineModel<WriteTarget>();
const { t } = useTranslation("chat");
const name = useId();
const open = ref(false);
const mode = ref<WriteMode>("normal");
const path = ref("");
const target = computed(() => parseWriteTarget(mode.value, path.value));
const labels = computed(() => writeModeLabels(t));
const shown = computed(() => value.value ?? props.preview);
const label = computed(() => (shown.value ? labels.value[shown.value.location][0] : t("writeTarget.trigger")));
const hint = computed(() => (shown.value?.source === "inferred" ? t("writeTarget.inferred") : undefined));
function select(item: WriteMode) {
	mode.value = item;
	path.value = shown.value?.location === item ? (shown.value.path ?? "") : "";
}
function show(next: boolean) {
	if (next) {
		mode.value = value.value?.location ?? "normal";
		path.value = value.value?.path ?? "";
	}
	open.value = next;
}
function save() {
	if (props.locked || target.value === null) return;
	value.value = target.value;
	open.value = false;
}
</script>

<template>
	<DialogRoot :open="open && !locked" @update:open="show">
		<DialogTrigger as-child>
			<PillButton data-testid="write-target-trigger" :disabled="locked" :title="shown?.path"
				:aria-label="[t('writeTarget.title'), hint, label, shown?.path].filter(Boolean).join(' · ')"
				class="@max-xs/composer:gap-1! @max-xs/composer:px-1.5! @max-xs/composer:text-[length:var(--kit-text-caption)]!">
				<span :class="shown && 'text-[var(--kit-accent)]'">{{ [hint, label, shown?.path?.split('/').at(-1)].filter(Boolean).join(' · ') }}</span>
			</PillButton>
		</DialogTrigger>
		<DialogPortal to="body">
			<DialogOverlay class="fixed inset-0 z-50 grid grid-cols-[minmax(0,1fr)] place-items-center bg-[var(--kit-overlay)] p-3 sm:p-4 data-[state=open]:[animation:var(--kit-animate-overlay-in)]">
				<DialogContent class="grid max-h-[90dvh] w-full min-w-0 max-w-md gap-3 overflow-auto overscroll-contain rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-4 text-[length:var(--kit-text-label)] text-[var(--kit-fg)] shadow-[var(--kit-shadow-modal)] [overflow-wrap:anywhere] sm:p-5">
					<DialogTitle class="text-[length:var(--kit-text-heading)] font-medium">{{ t("writeTarget.title") }}</DialogTitle>
					<DialogDescription class="text-[var(--kit-fg-muted)]">{{ t("writeTarget.description") }}</DialogDescription>
					<p v-if="mode === 'normal' && hint" class="text-[var(--kit-accent)]">
						{{ shown?.location === "confirm" ? t("writeTarget.choose") : [hint, label, shown?.path].filter(Boolean).join(" · ") }}
					</p>
					<fieldset class="grid gap-1">
						<label v-for="item in writeModes" :key="item" class="flex cursor-pointer items-start gap-2 rounded-[var(--kit-radius-sm)] p-2 hover:bg-[var(--kit-bg-subtle)] has-checked:bg-[var(--kit-bg-subtle)]">
							<input type="radio" :name="name" :value="item" :checked="mode === item" class="mt-1 accent-[var(--kit-accent)]" @change="select(item)" />
							<span class="grid gap-1"><span class="font-medium">{{ labels[item][0] }}</span>
								<span class="text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">{{ labels[item][1] }}</span>
							</span>
						</label>
					</fieldset>
					<label v-if="mode === 'cloud' || mode === 'local'" class="grid gap-1">
						{{ t("writeTarget.path") }}
						<input v-model="path" class="h-10 w-full min-w-0 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]" :aria-invalid="target === null" autocomplete="off" spellcheck="false" />
						<span class="text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">{{ t(mode === "cloud" ? "writeTarget.cloudPath" : "writeTarget.localPath") }}</span>
						<span v-if="target === null" role="alert" class="text-[var(--kit-danger)]">{{ t("writeTarget.invalidPath") }}</span>
					</label>
					<div class="kit-approval-actions">
						<DialogClose as-child><button type="button">{{ t("writeTarget.cancel") }}</button></DialogClose>
						<button type="button" class="kit-approval-primary" :disabled="locked || target === null" @click="save">{{ t("writeTarget.save") }}</button>
					</div>
				</DialogContent>
			</DialogOverlay>
		</DialogPortal>
	</DialogRoot>
</template>
