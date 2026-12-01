<script setup lang="ts">
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@openagentpack/kit-chat-ui-vue";
import { computed } from "vue";
import { useTranslation } from "../../i18n/index.ts";
import type { WorkspacePickKind, WorkspaceSnapshot } from "../../lib/local-workspace.ts";

const props = defineProps<{
	state: WorkspaceSnapshot;
	disabled: boolean;
	onChange: (kind: WorkspacePickKind | null) => void;
}>();
const { t } = useTranslation("chat");
const path = computed(() =>
	props.state.selection?.path === "." ? t("sender.workspaceRoot") : props.state.selection?.path,
);
const description = computed(() =>
	props.state.selection?.kind === "file"
		? t("sender.workspaceSelectedFile", { path: path.value })
		: t("sender.workspaceDirectory", { path: path.value }),
);
const locked = computed(() => props.disabled || props.state.busy);
const action =
	"inline-flex min-h-9 items-center rounded-[var(--kit-radius-sm)] text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)] enabled:hover:bg-[var(--kit-bg-subtle)] enabled:hover:text-[var(--kit-fg)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]";
</script>
<template>
	<div v-if="state.available || state.error" class="flex min-w-0 flex-wrap items-center" :aria-busy="state.busy">
		<template v-if="state.available">
			<button type="button" :class="[action, 'min-w-0 max-w-[min(42vw,20rem)] gap-1.5 px-2']" :disabled="locked"
				:title="state.selection ? description : t('sender.workspaceHint')"
				:aria-label="state.selection ? t('sender.chooseWorkspace') + ' · ' + description : t('sender.chooseWorkspace')" @click="onChange('any')">
				<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" class="size-4 shrink-0">
					<path :d="state.selection?.kind === 'file' ? 'M14 3H6v18h13V8z M14 3v5h5' : 'M3 7V5h6l2 2h10v13H3z'" />
				</svg>
				<span class="truncate">{{ state.busy ? t("sender.workspacePicking") : path ?? t("sender.chooseWorkspace") }}</span>
			</button>
			<Menu>
				<MenuTrigger as-child>
					<button type="button" :aria-label="t('sender.workspaceOptions')" :title="t('sender.workspaceOptions')" :disabled="locked" :class="[action, 'px-1.5']">
						<svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" class="size-3.5"><path d="m4 6 4 4 4-4" /></svg>
					</button>
				</MenuTrigger>
				<MenuContent>
					<MenuItem @select="onChange('file')">{{ t("sender.workspaceFile") }}</MenuItem>
					<MenuItem v-if="state.selection" @select="onChange(null)">{{ t("sender.workspaceClear") }}</MenuItem>
				</MenuContent>
			</Menu>
		</template>
		<span v-if="state.error" role="alert" class="basis-full px-2 text-[length:var(--kit-text-caption)] text-[var(--kit-danger)]">{{ state.error }}</span>
	</div>
</template>
