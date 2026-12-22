<script setup lang="ts">
import type { LocalToolsState } from "@openagentkit/sdk/sessions";
import { ConfirmDialog, PillButton, Switch, ToolIcon } from "@openagentpack/kit-chat-ui-vue";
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
import { computed, onScopeDispose, ref, watch } from "vue";
import { useTranslation } from "../../i18n/index.ts";
import {
	connectionValid,
	DEFAULT_TOOLS_PORT,
	type DesktopPicker,
	type LocalWorkspace,
	localCallLabel,
	localDiagnostics,
	localToolError,
	localToolInfo,
	localToolStatus,
	onAutomaticReset,
	selectionAfterConnect,
	suggestedTools,
} from "../../lib/local-tools.ts";

const props = defineProps<{ workspace: LocalWorkspace; state: LocalToolsState; locked?: boolean }>();
const { t } = useTranslation("chat");
const FIELD = "h-10 w-full rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg)] px-3";
const NOTE = "text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]";
const PRIMARY =
	"cursor-pointer rounded-full bg-[var(--kit-accent)] px-4 py-2 font-medium text-[var(--kit-accent-fg)] disabled:cursor-not-allowed disabled:opacity-50";
const open = ref(false);
const port = ref(DEFAULT_TOOLS_PORT);
const code = ref("");
const selected = ref<string[]>([]);
const automatic = ref(false);
const confirm = ref(false);
const saving = ref(false);
const error = ref("");
const status = computed(() => localToolStatus(props.state));
const busy = computed(() => saving.value || props.state.busy);
const recovering = computed(() => props.state.registered && !props.state.enabled);
const frozen = computed(() => busy.value || (props.locked && !recovering.value));
const groups = computed(() =>
	(["file", "shell", "mcp", "skill"] as const)
		.map((kind) => ({ kind, tools: props.state.tools.filter((tool) => tool.kind === kind) }))
		.filter((entry) => entry.tools.length),
);
onScopeDispose(
	onAutomaticReset(props.workspace.controller, () => {
		automatic.value = false;
		confirm.value = false;
	}),
);
watch(open, () => {
	error.value = "";
	code.value = "";
	confirm.value = false;
	selected.value = [...suggestedTools(props.state)];
	automatic.value = props.state.automatic;
});
async function run(action: () => Promise<void>, cli = false) {
	if (saving.value) return;
	saving.value = true;
	error.value = "";
	try {
		await action();
	} catch {
		error.value = cli ? "localTools.connectFailed" : "localTools.failed";
	} finally {
		saving.value = false;
	}
}
function connect(picker?: DesktopPicker) {
	const entered = code.value;
	code.value = "";
	void run(async () => {
		if (!(await props.workspace.connect(port.value, entered, picker))) return;
		selected.value = selectionAfterConnect(props.workspace.controller.getSnapshot(), picker, selected.value);
		automatic.value = false;
		confirm.value = false;
	}, !props.workspace.desktop);
}
function save() {
	confirm.value = false;
	void run(async () => {
		await props.workspace.controller.enable(selected.value, automatic.value);
		open.value = false;
	});
}
function disable() {
	void run(async () => {
		await props.workspace.controller.disable();
		open.value = false;
	});
}
</script>

<template>
	<DialogRoot v-model:open="open">
		<DialogTrigger as-child>
			<PillButton data-testid="local-tools-trigger" :aria-label="t('localTools.title')">
				<template #icon><ToolIcon :size="16" /></template>
				{{ t("localTools.title") }}
				<template v-if="status !== 'title'" #trailing>
					<span role="status" :class="state.error ? 'text-[var(--kit-danger)]' : 'text-[var(--kit-accent)]'">{{ t(`localTools.${status}`) }}</span>
				</template>
			</PillButton>
		</DialogTrigger>
		<DialogPortal to="body">
			<DialogOverlay class="fixed inset-0 z-50 grid place-items-center bg-[var(--kit-overlay)] p-4 data-[state=open]:[animation:var(--kit-animate-overlay-in)]">
				<DialogContent class="grid max-h-[85dvh] w-full min-w-0 max-w-lg gap-3 overflow-y-auto overscroll-contain rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-5 text-[var(--kit-fg)] shadow-[var(--kit-shadow-modal)] [overflow-wrap:anywhere] data-[state=open]:[animation:var(--kit-animate-dialog-in)]">
					<div class="flex items-center justify-between gap-2">
						<DialogTitle class="text-[length:var(--kit-text-heading)] font-medium">{{ t("localTools.title") }}</DialogTitle>
						<DialogClose as-child><PillButton :chevron="false">{{ t("localTools.close") }}</PillButton></DialogClose>
					</div>
					<DialogDescription :class="NOTE">{{ t("localTools.intro") }}</DialogDescription>
					<p v-if="state.preset" :class="NOTE">{{ t("localTools.preset") }}</p>
					<template v-if="!state.connected">
						<p v-if="state.registered" class="text-[var(--kit-warning-fg)]">{{ t(state.preset ? "localTools.waiting" : "localTools.offline") }}</p>
						<template v-if="!workspace.desktop">
							<p>{{ t("localTools.cli") }}</p>
							<pre class="select-all max-h-60 overflow-auto overscroll-contain rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] p-3 font-mono text-[length:var(--kit-text-caption)] whitespace-pre-wrap [overflow-wrap:anywhere]">{{ workspace.command(port) }}</pre>
							<p :class="NOTE">{{ t("localTools.extras") }}</p>
							<p :class="NOTE">{{ t("localTools.mcpSafety") }}</p>
							<div class="grid grid-cols-2 gap-3">
								<label>
									{{ t("localTools.port") }}
									<input v-model="port" data-testid="local-tools-port" :class="FIELD" inputmode="numeric" maxlength="5" />
								</label>
								<label>
									{{ t("localTools.code") }}
									<input v-model="code" data-testid="local-tools-code" :class="FIELD" inputmode="numeric" autocomplete="off" maxlength="8" />
								</label>
							</div>
						</template>
						<button type="button" data-testid="local-tools-connect" :class="PRIMARY" :disabled="busy || (!workspace.desktop && !connectionValid(port, code))" @click="connect()">
							{{ t(workspace.desktop ? "localTools.choose" : "localTools.connect") }}
						</button>
					</template>
					<template v-else>
						<p class="font-medium">{{ t("localTools.workspace", { name: state.workspace }) }}</p>
						<p v-if="state.running" role="status">{{ t("localTools.running") }} · {{ localCallLabel(state, state.running) }}</p>
						<div v-if="workspace.desktop && !state.enabled" class="flex flex-wrap gap-2">
							<p :class="NOTE">{{ t("localTools.mcpSafety") }}</p>
							<PillButton :chevron="false" :disabled="busy" @click="connect('mcpConfig')">{{ t("localTools.mcpConfig") }}</PillButton>
							<PillButton :chevron="false" :disabled="busy" @click="connect('skillsDir')">{{ t("localTools.skillsDir") }}</PillButton>
						</div>
						<p v-if="state.diagnostics.length" class="whitespace-pre-wrap text-[var(--kit-warning-fg)]">{{ localDiagnostics(state) }}</p>
						<p v-if="!state.tools.length" :class="NOTE">{{ t("localTools.empty") }}</p>
						<div v-else class="grid gap-3">
							<fieldset v-for="group in groups" :key="group.kind" :disabled="frozen" class="min-w-0">
								<legend class="mb-1 font-medium">{{ t(`localTools.${group.kind}`) }}</legend>
								<label v-for="item in group.tools" :key="item.id" class="flex cursor-pointer items-start gap-3 rounded-[var(--kit-radius-sm)] py-2">
									<input v-model="selected" type="checkbox" :data-tool-id="item.id" :value="item.id" class="mt-1 size-4 shrink-0 accent-[var(--kit-accent)]" />
									<span class="grid min-w-0">
										<span>{{ localToolInfo(item).label }}</span>
										<span :class="NOTE">{{ localToolInfo(item).description }}</span>
									</span>
									<span v-if="item.confirmation && selected.includes(item.id)" class="ml-auto shrink-0" :class="NOTE">{{ t(automatic ? "localTools.automatic" : "localTools.confirm") }}</span>
								</label>
							</fieldset>
						</div>
						<div class="flex items-center justify-between gap-3 border-t border-[var(--kit-border)] pt-3" data-testid="local-tools-automatic">
							<span class="font-medium">{{ t("localTools.automatic") }}</span>
							<Switch v-model:checked="automatic" :disabled="busy || locked || !!state.error" :aria-label="t('localTools.automatic')" />
						</div>
						<p :class="NOTE">{{ t("localTools.autoNote") }}</p>
						<p class="text-[var(--kit-warning-fg)]">{{ t("localTools.warning") }}</p>
						<p v-if="locked && !recovering" :class="NOTE">{{ t("localTools.locked") }}</p>
						<div class="flex items-center justify-between gap-2">
							<span :class="NOTE">{{ t("localTools.selected", { total: selected.length }) }}</span>
							<button type="button" :class="PRIMARY" data-testid="local-tools-enable" :disabled="frozen || !selected.length" @click="automatic ? (confirm = true) : save()">
								{{ t(state.enabled ? "localTools.save" : "localTools.enable") }}
							</button>
						</div>
					</template>
					<p v-if="error || state.error" role="alert" class="text-[var(--kit-danger)]">{{ error === 'localTools.connectFailed' ? t(error) : localToolError(state) }}</p>
					<div class="flex flex-wrap justify-end gap-2">
						<PillButton v-if="state.error" :chevron="false" :disabled="busy" @click="run(workspace.controller.retry)">{{ t("localTools.retry") }}</PillButton>
						<PillButton v-if="state.connected" :chevron="false" :disabled="saving" @click="workspace.disconnect(); open = false">{{ t("localTools.disconnect") }}</PillButton>
						<PillButton v-if="state.enabled || state.registered" :chevron="false" :disabled="busy || locked" @click="disable">{{ t("localTools.disable") }}</PillButton>
					</div>
					<ConfirmDialog
						v-if="confirm && state.connected"
						:title="t('localTools.autoTitle')"
						:body="[t('localTools.warning'), t('localTools.autoNote')].join('\n\n')"
						:confirm-label="t('localTools.autoConfirm')"
						:on-confirm="save"
						:on-cancel="() => (confirm = false)"
					/>
				</DialogContent>
			</DialogOverlay>
		</DialogPortal>
	</DialogRoot>
</template>
