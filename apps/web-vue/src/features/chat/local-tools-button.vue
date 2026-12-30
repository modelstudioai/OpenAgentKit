<script setup lang="ts">
import type { WriteTarget } from "@openagentkit/sdk/protocol";
import type { LocalToolsState } from "@openagentkit/sdk/sessions";
import { PillButton, SearchIcon, ToolIcon, withIdentifierBreaks, XIcon } from "@openagentpack/kit-chat-ui-vue";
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
import { computed, ref, watch } from "vue";
import { useTranslation } from "../../i18n/index.ts";
import {
	canConfigureLocalTools,
	connectionValid,
	DEFAULT_TOOLS_PORT,
	type DesktopPicker,
	enabledLocalWorkspace,
	type LocalWorkspace,
	localCallLabel,
	localDiagnostics,
	localExtensionGroups,
	localSelectionSummary,
	localToolError,
	localToolStatus,
	localToolsActive,
	localToolWaiting,
	localWorkspaceName,
	permissionMode,
	selectionAfterConnect,
	suggestedTools,
} from "../../lib/local-tools.ts";
import WriteTargetButton from "./write-target-button.vue";

const props = defineProps<{
	workspace: LocalWorkspace;
	state: LocalToolsState;
	locked?: boolean;
	preview?: WriteTarget;
}>();
const writeTarget = defineModel<WriteTarget>();
const { t } = useTranslation("chat");
const ToolLabel = ({ text }: { text: string }) => withIdentifierBreaks(text);
const FIELD =
	"h-10 min-w-0 w-full rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg)] px-3 font-mono text-base tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";
const NOTE = "text-[length:var(--kit-text-label)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)]";
const PRIMARY =
	"inline-flex h-8 cursor-pointer items-center justify-center rounded-full bg-[var(--kit-accent)] px-3 text-[length:var(--kit-text-label)] font-medium whitespace-nowrap text-[var(--kit-accent-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50";
const open = ref(false);
const body = ref<HTMLDivElement>();
const port = ref(DEFAULT_TOOLS_PORT);
const code = ref("");
const selected = ref<string[]>([]);
const saving = ref(false);
const error = ref("");
const status = computed(() => localToolStatus(props.state));
const permission = computed(() => permissionMode(props.state));
const directory = computed(() => enabledLocalWorkspace(props.state));
const label = computed(() =>
	[t("localTools.title"), directory.value, status.value !== "title" && t(`localTools.${status.value}`)]
		.filter(Boolean)
		.join(" · "),
);
const busy = computed(() => saving.value || props.state.busy);
const frozen = computed(() => busy.value || (props.locked && !props.state.awaitingConnection));
const supported = computed(() => canConfigureLocalTools(props.state));
const summary = computed(() => localSelectionSummary(props.state, selected.value));
const connectDisabled = computed(
	() => busy.value || (!props.workspace.desktop && !connectionValid(port.value, code.value)),
);
const canSave = computed(
	() =>
		supported.value && props.state.connected && !frozen.value && selected.value.length > 0 && !summary.value.overLimit,
);
const pickers = { mcp: "mcpConfig", skill: "skillsDir" } as const;
const queries = ref({ mcp: "", skill: "" });
const groups = computed(() =>
	localExtensionGroups(props.state.tools, queries.value)
		.map((group) => ({
			...group,
			search: t(group.kind === "mcp" ? "localTools.searchMcp" : "localTools.searchSkill"),
			picker: props.workspace.desktop && !props.state.enabled ? pickers[group.kind] : undefined,
		}))
		.filter((group) => group.total || group.picker),
);
watch(open, () => {
	queries.value = { mcp: "", skill: "" };
	error.value = "";
	code.value = "";
	selected.value = [...suggestedTools(props.state)];
});
watch(
	() => props.state.connected,
	() => {
		queries.value = { mcp: "", skill: "" };
		if (body.value) body.value.scrollTop = 0;
	},
);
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
	}, !props.workspace.desktop);
}
function save() {
	if (!canSave.value) return;
	void run(async () => {
		// 新选择的工具不继承旧授权范围，重连时同样回到逐次确认。
		await props.workspace.controller.enable(selected.value, false);
		open.value = false;
	});
}
</script>

<template>
	<DialogRoot v-model:open="open">
		<DialogTrigger as-child>
			<PillButton data-testid="local-tools-trigger" class="@max-xs/composer:shrink-0! @max-xs/composer:gap-1! @max-xs/composer:px-1.5! @max-xs/composer:text-[length:var(--kit-text-caption)]!" :aria-label="label" :title="directory ? label : undefined">
				<template #icon><ToolIcon :size="16" /></template>
				<span :class="status !== 'title' && '@max-sm/composer:sr-only'">{{ t("localTools.title") }}<template v-if="directory"> · <bdi data-testid="local-tools-folder" class="inline-block max-w-24 truncate align-bottom">{{ directory }}</bdi></template></span>
				<template v-if="status !== 'title'" #trailing>
					<span role="status" :class="state.error ? 'text-[var(--kit-danger)]' : 'text-[var(--kit-accent)]'">{{ t(`localTools.${status}`) }}</span>
				</template>
			</PillButton>
		</DialogTrigger>
		<DialogPortal to="body">
			<DialogOverlay class="fixed inset-0 z-50 grid grid-cols-[minmax(0,1fr)] place-items-center bg-[var(--kit-overlay)] p-3 sm:p-4 data-[state=open]:[animation:var(--kit-animate-overlay-in)]">
				<DialogContent class="flex max-h-[90dvh] w-full min-w-0 max-w-2xl flex-col overflow-hidden rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg)] shadow-[var(--kit-shadow-modal)] [overflow-wrap:anywhere] data-[state=open]:[animation:var(--kit-animate-dialog-in)]">
					<div class="flex shrink-0 items-center justify-between gap-2 pt-3 pr-3 pb-2 pl-4 sm:pl-5">
						<DialogTitle class="text-[length:var(--kit-text-heading)] font-medium">{{ t("localTools.title") }}</DialogTitle>
						<DialogClose as-child>
							<button type="button" :aria-label="t('localTools.close')" class="grid size-8 shrink-0 cursor-pointer place-items-center rounded-full text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]">
								<XIcon :size="20" />
							</button>
						</DialogClose>
					</div>
					<div ref="body" class="grid min-h-0 min-w-0 gap-3 overflow-y-auto overscroll-contain px-4 pt-1 pb-4 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] sm:px-5">
						<DialogDescription :class="NOTE">{{ t("localTools.intro") }}</DialogDescription>
						<p v-if="supported && !error && !state.error && state.awaitingConnection" class="text-[var(--kit-warning-fg)]">{{ localToolWaiting(state) }}</p>
						<template v-if="!state.connected && supported && !workspace.desktop">
							<div class="grid min-w-0 gap-2">
								<p>{{ t("localTools.cli") }}</p>
								<pre data-testid="local-tools-cli-command" tabindex="0" class="min-w-0 max-h-[min(35dvh,16rem)] overflow-auto overscroll-contain rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] p-3 font-mono text-[length:var(--kit-text-caption)] whitespace-pre-wrap select-all [overflow-wrap:anywhere]">{{ workspace.command(port) }}</pre>
								<p :class="NOTE">{{ t("localTools.extras") }}</p>
								<p :class="NOTE">{{ t("localTools.mcpSafety") }}</p>
							</div>
						</template>
						<template v-else-if="state.connected && supported">
							<div class="grid min-w-0 gap-1 rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] px-3 py-2">
								<p class="font-medium"><ToolLabel :text="t('localTools.workspace', { name: localWorkspaceName(state) })" /></p>
								<p v-if="summary.builtins" :class="NOTE" data-testid="local-tools-included">{{ summary.builtins }}</p>
							</div>
							<p class="text-[var(--kit-warning-fg)]">{{ t("localTools.warning") }}</p>
							<p v-if="state.running" role="status">{{ t("localTools.running") }} · {{ localCallLabel(state, state.running) }}</p>
							<p v-if="state.diagnostics.length" class="whitespace-pre-wrap text-[var(--kit-warning-fg)]">{{ localDiagnostics(state) }}</p>
							<p v-if="!state.tools.length && !groups.length" :class="NOTE">{{ t("localTools.empty") }}</p>
							<fieldset v-for="group in groups" :key="group.kind" class="grid min-w-0 gap-1">
								<legend class="sr-only">{{ t(`localTools.${group.kind}`) }}</legend>
								<div class="mb-1 flex flex-wrap items-center justify-between gap-2">
									<span aria-hidden="true" class="font-medium">{{ t(`localTools.${group.kind}`) }}</span>
									<PillButton v-if="group.picker" :chevron="false" :disabled="busy" @click="connect(group.picker)">{{ group.picker === "mcpConfig" ? t("localTools.mcpConfig") : t("localTools.skillsDir") }}</PillButton>
								</div>
								<p v-if="group.picker === 'mcpConfig'" :class="NOTE">{{ t("localTools.mcpSafety") }}</p>
								<div v-if="group.total" class="relative mt-1 flex min-w-0 items-center">
									<SearchIcon :size="16" class="pointer-events-none absolute left-3 text-[var(--kit-fg-muted)]" />
									<input v-model="queries[group.kind]" type="search" :data-testid="`local-tools-search-${group.kind}`" :aria-label="group.search" :placeholder="group.search" class="h-9 w-full min-w-0 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg)] px-9 text-[length:var(--kit-text-label)] placeholder:text-[var(--kit-fg-muted)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)] [&::-webkit-search-cancel-button]:hidden" />
									<button v-if="queries[group.kind]" type="button" :aria-label="t('localTools.clearSearch')" class="absolute right-1 grid size-7 cursor-pointer place-items-center rounded-full text-[var(--kit-fg-muted)] hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]" @click="($event.currentTarget as HTMLElement).parentElement?.querySelector('input')?.focus(); queries[group.kind] = ''">
										<XIcon :size="16" />
									</button>
								</div>
								<p v-if="group.total && !group.tools.length" role="status" class="py-3 text-center" :class="NOTE">{{ t(group.kind === 'mcp' ? 'localTools.noMcp' : 'localTools.noSkill') }}</p>
								<div class="max-h-52 overflow-y-auto">
									<label v-for="item in group.tools" :key="item.id" class="flex min-w-0 cursor-pointer items-start gap-2.5 rounded-[var(--kit-radius-sm)] px-2 py-2 transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-bg-subtle)] has-[:checked]:bg-[var(--kit-nav-active)] has-[:disabled]:cursor-not-allowed motion-reduce:transition-none">
										<input v-model="selected" type="checkbox" :data-tool-id="item.id" :value="item.id" :disabled="frozen" class="mt-1 size-4 shrink-0 accent-[var(--kit-accent)]" />
										<span class="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5 sm:flex-nowrap sm:gap-x-3">
											<span class="min-w-0 font-medium sm:w-1/3 sm:shrink-0" :title="item.label"><ToolLabel :text="item.label" /></span>
											<span v-if="item.confirmation && selected.includes(item.id)" class="ml-auto max-w-full shrink-0 self-start rounded-[var(--kit-radius-xs)] bg-[var(--kit-surface)] px-1.5 text-center text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)] sm:order-last sm:max-w-1/3">{{ t(`localTools.${permission}`) }}</span>
											<span class="min-w-0 basis-full sm:flex-1" :class="NOTE" :title="item.description">{{ item.description }}</span>
										</span>
									</label>
								</div>
							</fieldset>
							<div class="grid min-w-0 gap-1.5">
								<p :class="NOTE" data-testid="local-tools-policy">{{ t(`localTools.${permission}Hint`) }}</p>
								<p v-if="permission !== 'ask'" :class="NOTE">{{ t("localTools.changeReset") }}</p>
								<p v-if="locked && !state.awaitingConnection" :class="NOTE">{{ t("localTools.locked") }}</p>
								<div v-if="localToolsActive(state)" class="mt-1 flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--kit-border)] pt-3">
									<span class="font-medium">{{ t("writeTarget.title") }}</span>
									<WriteTargetButton v-model="writeTarget" :preview="preview" :locked="locked || saving" />
								</div>
							</div>
						</template>
						<p v-if="!supported" role="alert" class="text-[var(--kit-danger)]">{{ localToolError(state) }}</p>
					</div>
					<div v-if="state.connected || supported" class="grid max-h-[55dvh] min-w-0 shrink-0 gap-2 overflow-y-auto overscroll-contain border-t border-[var(--kit-border)] px-4 py-3 sm:px-5 sm:py-4">
						<div v-if="supported && (error || state.error)" class="flex max-h-[25dvh] min-w-0 items-start gap-2 overflow-y-auto overscroll-contain text-[length:var(--kit-text-label)]">
							<p role="alert" class="min-w-0 flex-1 text-[var(--kit-danger)]">{{ error === 'localTools.connectFailed' ? t(error) : localToolError(state) }}</p>
							<PillButton v-if="state.error && state.errorCode !== 'upgradeRequired'" class="max-w-1/2 shrink-0" :chevron="false" :disabled="busy" @click="run(workspace.controller.retry)">{{ t("localTools.retry") }}</PillButton>
						</div>
						<form v-if="!state.connected" class="grid min-w-0 gap-3" @submit.prevent.stop="!connectDisabled && connect()">
							<div v-if="!workspace.desktop" class="grid grid-cols-2 items-end gap-3 text-[length:var(--kit-text-label)]">
								<label class="grid min-w-0 gap-1 font-medium">
									{{ t("localTools.port") }}
									<input v-model="port" data-testid="local-tools-port" :class="FIELD" inputmode="numeric" maxlength="5" />
								</label>
								<label class="grid min-w-0 gap-1 font-medium">
									{{ t("localTools.code") }}
									<input v-model="code" data-testid="local-tools-code" :class="FIELD" inputmode="numeric" autocomplete="off" maxlength="8" />
								</label>
							</div>
							<button type="submit" data-testid="local-tools-connect" class="justify-self-end" :class="PRIMARY" :disabled="connectDisabled">
								{{ t(workspace.desktop ? "localTools.choose" : "localTools.connect") }}
							</button>
						</form>
						<div v-else class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
							<span v-if="supported && summary.overLimit" role="alert" class="text-[var(--kit-danger)]">{{ t("localTools.overLimit") }}</span>
							<span v-else-if="supported && summary.extensions" class="mr-auto" :class="NOTE">{{ t("localTools.selected", { total: summary.extensions }) }}</span>
							<div class="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
								<PillButton class="whitespace-nowrap" :chevron="false" :disabled="saving" @click="workspace.disconnect(); open = false">{{ t("localTools.disconnect") }}</PillButton>
								<button v-if="supported" type="button" :class="PRIMARY" data-testid="local-tools-enable" :disabled="!canSave" @click="save()">
									{{ t(state.enabled ? "localTools.save" : "localTools.enable") }}
								</button>
							</div>
						</div>
					</div>
				</DialogContent>
			</DialogOverlay>
		</DialogPortal>
	</DialogRoot>
</template>
