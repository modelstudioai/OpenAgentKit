<script setup lang="ts">
import type { LocalToolsState } from "@openagentkit/sdk/sessions";
import {
	ConfirmDialog,
	Menu,
	MenuContent,
	MenuItem,
	MenuLabel,
	MenuTrigger,
	PillButton,
} from "@openagentpack/kit-chat-ui-vue";
import { computed } from "vue";
import { useTranslation } from "../../i18n/index.ts";
import { type LocalWorkspace, permissionMode } from "../../lib/local-tools.ts";
import { useLocalPermission } from "./use-local-permission.ts";

const props = defineProps<{ workspace: LocalWorkspace; state: LocalToolsState; locked?: boolean }>();
const { t } = useTranslation("chat");
const modes = ["ask", "turn", "session"] as const;
const current = computed(() => permissionMode(props.state));
const { canGrant, request, confirmation } = useLocalPermission(props);
function select(mode: (typeof modes)[number]) {
	if (mode === current.value) return;
	if (mode === "ask") props.workspace.controller.setPermission("ask");
	else request(mode);
}
</script>

<template>
	<Menu>
		<MenuTrigger as-child>
			<PillButton
				data-testid="local-permission-trigger"
				:aria-label="[t('localTools.permissionTitle'), t(`localTools.${current}`)].join(' · ')"
				:title="t(`localTools.${current}`)"
				class="@max-xs/composer:gap-1! @max-xs/composer:px-1.5! @max-xs/composer:text-[length:var(--kit-text-caption)]!"
			>
				<span :class="current !== 'ask' && 'text-[var(--kit-accent)]'">
 <template v-if="current === 'session'"><span class="@max-sm/composer:hidden">{{ t("localTools.session") }}</span><span class="hidden @max-sm/composer:inline">{{ t("localTools.sessionShort") }}</span></template>
 <template v-else>{{ t(`localTools.${current}`) }}</template></span>
			</PillButton>
		</MenuTrigger>
		<MenuContent side="top" align="start" :collision-padding="12" class="max-h-[var(--reka-dropdown-menu-content-available-height)] w-80 max-w-[calc(100vw-2*var(--kit-space-3))] overflow-y-auto!">
			<MenuLabel>{{ t("localTools.permissionTitle") }}</MenuLabel>
			<MenuItem
				v-for="mode in modes"
				:key="mode"
				:active="current === mode"
				:disabled="mode !== 'ask' && !canGrant"
				:data-testid="`local-permission-${mode}`"
				:text-value="t(`localTools.${mode}`)"
				class="[&_.truncate]:whitespace-normal!"
				@select="select(mode)"
			>
				{{ t(`localTools.${mode}`) }}
				<template #description>{{ t(`localTools.${mode}Hint`) }}</template>
			</MenuItem>
			<MenuLabel class="whitespace-normal!">
				{{ t(!state.connected || !state.enabled ? "localTools.enableFirst" : locked ? "localTools.locked" : "localTools.protectedNote") }}
			</MenuLabel>
		</MenuContent>
	</Menu>
	<Teleport to="body"><ConfirmDialog v-if="confirmation" v-bind="confirmation" /></Teleport>
</template>
