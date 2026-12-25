<script setup lang="ts">
import type { LocalToolsState } from "@openagentkit/sdk/sessions";
import {
	ConfirmDialog,
	PillButton,
	Switch,
	ToolIcon,
	withIdentifierBreaks,
	XIcon,
} from "@openagentpack/kit-chat-ui-vue";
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
const automatic = ref(false);
const confirm = ref(false);
const saving = ref(false);
const error = ref("");
const status = computed(() => localToolStatus(props.state));
const busy = computed(() => saving.value || props.state.busy);
const frozen = computed(() => busy.value || (props.locked && !props.state.awaitingConnection));
const supported = computed(() => props.state.errorCode !== "unsupported");
const connectDisabled = computed(
	() => busy.value || (!props.workspace.desktop && !connectionValid(port.value, code.value)),
);
const canSave = computed(
	() =>
		supported.value &&
		props.state.connected &&
		!frozen.value &&
		selected.value.length > 0 &&
		(!automatic.value || (!props.locked && !props.state.error)),
);
const pickers = { file: undefined, shell: undefined, mcp: "mcpConfig", skill: "skillsDir" } as const;
const groups = computed(() =>
	(["file", "shell", "mcp", "skill"] as const)
		.map((kind) => ({
			kind,
			picker: props.workspace.desktop && !props.state.enabled ? pickers[kind] : undefined,
			tools: props.state.tools
				.filter((tool) => tool.kind === kind)
				.map((tool) => ({ ...tool, ...localToolInfo(tool) })),
		}))
		.filter((entry) => entry.tools.length || entry.picker),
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
	automatic.value = props.state.automatic && !(props.locked && props.state.awaitingConnection);
});
watch(
	() => props.state.connected,
	() => {
		if (body.value) body.value.scrollTop = 0;
	},
);
// 进入新回合时撤回尚未提交的选择。等待重连只允许用户按逐次确认模式重新授权。
watch([() => props.locked, () => props.state.awaitingConnection], ([locked, awaiting]) => {
	if (!locked) return;
	confirm.value = false;
	automatic.value = props.state.automatic && !awaiting;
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
function save(confirmed = false) {
	if (!canSave.value || (confirmed && !confirm.value)) return;
	if (automatic.value && !confirmed) {
		confirm.value = true;
		return;
	}
	confirm.value = false;
	void run(async () => {
		await props.workspace.controller.enable(selected.value, automatic.value);
		open.value = false;
	});
}
</script>

<template>
	<DialogRoot v-model:open="open">
		<DialogTrigger as-child>
			<PillButton data-testid="local-tools-trigger" class="@max-xs/composer:gap-1! @max-xs/composer:px-1.5! @max-xs/composer:text-[length:var(--kit-text-caption)]!" :aria-label="t('localTools.title')">
				<template #icon><ToolIcon :size="16" /></template>
				<span :class="status !== 'title' && '@max-sm/composer:sr-only'">{{ t("localTools.title") }}</span>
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
						<p v-if="supported && state.awaitingConnection" class="text-[var(--kit-warning-fg)]">{{ t("localTools.waiting") }}</p>
						<template v-if="!state.connected && supported && !workspace.desktop">
							<div class="grid min-w-0 gap-2">
								<p>{{ t("localTools.cli") }}</p>
								<pre data-testid="local-tools-cli-command" tabindex="0" class="min-w-0 max-h-[min(35dvh,16rem)] overflow-auto overscroll-contain rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] p-3 font-mono text-[length:var(--kit-text-caption)] whitespace-pre-wrap select-all [overflow-wrap:anywhere]">{{ workspace.command(port) }}</pre>
								<p :class="NOTE">{{ t("localTools.extras") }}</p>
								<p :class="NOTE">{{ t("localTools.mcpSafety") }}</p>
							</div>
						</template>
						<template v-else-if="state.connected && supported">
							<p class="min-w-0 rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] px-3 py-2 font-medium"><ToolLabel :text="t('localTools.workspace', { name: state.workspace })" /></p>
							<p v-if="state.running" role="status">{{ t("localTools.running") }} · {{ localCallLabel(state, state.running) }}</p>
							<p v-if="state.diagnostics.length" class="whitespace-pre-wrap text-[var(--kit-warning-fg)]">{{ localDiagnostics(state) }}</p>
							<p v-if="!groups.length" :class="NOTE">{{ t("localTools.empty") }}</p>
							<fieldset v-for="group in groups" :key="group.kind" class="grid min-w-0 gap-1">
								<legend class="sr-only">{{ t(`localTools.${group.kind}`) }}</legend>
								<div class="mb-1 flex flex-wrap items-center justify-between gap-2">
									<span aria-hidden="true" class="font-medium">{{ t(`localTools.${group.kind}`) }}</span>
									<PillButton v-if="group.picker" :chevron="false" :disabled="busy" @click="connect(group.picker)">{{ group.picker === "mcpConfig" ? t("localTools.mcpConfig") : t("localTools.skillsDir") }}</PillButton>
								</div>
								<p v-if="group.picker === 'mcpConfig'" :class="NOTE">{{ t("localTools.mcpSafety") }}</p>
								<label v-for="item in group.tools" :key="item.id" class="flex min-w-0 cursor-pointer items-start gap-2.5 rounded-[var(--kit-radius-sm)] px-2 py-2 transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-bg-subtle)] has-[:checked]:bg-[var(--kit-nav-active)] has-[:disabled]:cursor-not-allowed motion-reduce:transition-none">
									<input v-model="selected" type="checkbox" :data-tool-id="item.id" :value="item.id" :disabled="frozen" class="mt-1 size-4 shrink-0 accent-[var(--kit-accent)]" />
									<span class="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5 sm:flex-nowrap sm:gap-x-3">
										<span class="min-w-0 font-medium sm:w-1/3 sm:shrink-0" :title="item.label"><ToolLabel :text="item.label" /></span>
										<span v-if="item.confirmation && selected.includes(item.id)" class="ml-auto max-w-full shrink-0 self-start rounded-[var(--kit-radius-xs)] bg-[var(--kit-surface)] px-1.5 text-center text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)] sm:order-last sm:max-w-1/3">{{ t(automatic ? "localTools.automatic" : "localTools.confirm") }}</span>
										<span class="min-w-0 basis-full sm:flex-1" :class="NOTE" :title="item.description">{{ item.description }}</span>
									</span>
								</label>
							</fieldset>
							<div class="grid min-w-0 gap-1.5 border-t border-[var(--kit-border)] pt-3">
								<div class="flex items-center justify-between gap-3" data-testid="local-tools-automatic">
									<span class="font-medium">{{ t("localTools.automatic") }}</span>
									<Switch v-model:checked="automatic" :disabled="busy || locked || !!state.error" :aria-label="t('localTools.automatic')" />
								</div>
								<p :class="NOTE">{{ t("localTools.autoNote") }}</p>
								<p class="text-[var(--kit-warning-fg)]">{{ t("localTools.warning") }}</p>
								<p v-if="locked && !state.awaitingConnection" :class="NOTE">{{ t("localTools.locked") }}</p>
							</div>
						</template>
						<p v-if="!supported" role="alert" class="text-[var(--kit-danger)]">{{ localToolError(state) }}</p>
					</div>
					<div v-if="state.connected || supported" class="grid max-h-[55dvh] min-w-0 shrink-0 gap-2 overflow-y-auto overscroll-contain border-t border-[var(--kit-border)] px-4 py-3 sm:px-5 sm:py-4">
						<div v-if="supported && (error || state.error)" class="flex max-h-[25dvh] min-w-0 items-start gap-2 overflow-y-auto overscroll-contain text-[length:var(--kit-text-label)]">
							<p role="alert" class="min-w-0 flex-1 text-[var(--kit-danger)]">{{ error === 'localTools.connectFailed' ? t(error) : localToolError(state) }}</p>
							<PillButton v-if="state.error" class="max-w-1/2 shrink-0" :chevron="false" :disabled="busy" @click="run(workspace.controller.retry)">{{ t("localTools.retry") }}</PillButton>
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
							<span v-if="supported" class="mr-auto" :class="NOTE">{{ t("localTools.selected", { total: selected.length }) }}</span>
							<div class="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
								<PillButton class="whitespace-nowrap" :chevron="false" :disabled="saving" @click="workspace.disconnect(); open = false">{{ t("localTools.disconnect") }}</PillButton>
								<button v-if="supported" type="button" :class="PRIMARY" data-testid="local-tools-enable" :disabled="!canSave" @click="save()">
									{{ t(state.enabled ? "localTools.save" : "localTools.enable") }}
								</button>
							</div>
						</div>
					</div>
				</DialogContent>
				<ConfirmDialog
					v-if="confirm && state.connected && supported && !locked && automatic && !state.error"
					:busy="busy"
					:title="t('localTools.autoTitle')"
					:body="[t('localTools.warning'), t('localTools.autoNote')].join('\n\n')"
					:confirm-label="t('localTools.autoConfirm')"
					:on-confirm="() => save(true)"
					:on-cancel="() => (confirm = false)"
				/>
			</DialogOverlay>
		</DialogPortal>
	</DialogRoot>
</template>
