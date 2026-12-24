<script setup lang="ts">
import type { MemberAuthController } from "@openagentkit/sdk/auth";
import {
	MemberPasswordSchema,
	type MemberPasswordUpdateRequest,
	MemberUsernameSchema,
	type MemberView,
} from "@openagentkit/sdk/protocol";
import { ErrorState } from "@openagentpack/kit-chat-ui-vue";
import {
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogOverlay,
	DialogPortal,
	DialogRoot,
	DialogTitle,
} from "reka-ui";
import { computed, ref, useId, watch } from "vue";
import { useTranslation } from "../../i18n/index.ts";

const props = defineProps<{
	member?: MemberView;
	onUpdate?: (input: MemberPasswordUpdateRequest) => Promise<void>;
	linkSources?: readonly { id: string; label: string }[];
	onLink?: (sourceId?: string) => Promise<void>;
	pending: boolean;
	error: string | null;
	onComplete: MemberAuthController["completeOidcOnboarding"];
	onLogout: () => Promise<void>;
}>();
const { t } = useTranslation("auth");
const noticeId = useId();
const fieldClass =
	"mt-1 block min-h-11 w-full rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] px-3 text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]";
const buttonClass =
	"min-h-11 w-full rounded-[var(--kit-radius-sm)] px-3 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:opacity-50";

type Action = "bind" | "set" | "change";
type Issue = "usernameRule" | "passwordRule" | "mismatch" | "failed";
const action = ref<Action>();
const issue = ref<Issue>();
const visible = ref<Record<string, boolean>>({});
const working = ref(false);
const hideError = ref(false);
const busy = computed(() => props.pending || working.value);
const message = computed(() =>
	issue.value && (issue.value !== "failed" || !props.error)
		? t(`onboarding.${issue.value}`)
		: hideError.value
			? null
			: props.error,
);
const primary = `${buttonClass} bg-[var(--kit-accent)] text-[var(--kit-accent-fg)]`;
const secondary = `${buttonClass} border border-[var(--kit-border)]`;
const submitLabel = computed(() => (action.value === "bind" ? "bindSubmit" : action.value));
const secrets = computed(() => [
	...(action.value === "change" ? [{ name: "current_password", label: t("onboarding.current"), current: true }] : []),
	{
		name: "password",
		label: t(action.value === "bind" ? "password" : "onboarding.newPassword"),
		current: action.value === "bind",
	},
	...(action.value !== "bind" ? [{ name: "confirm_password", label: t("onboarding.confirm"), current: false }] : []),
]);
const panel = ref<HTMLElement>();
watch(
	action,
	(next) => {
		const dialog = panel.value?.parentElement;
		if (!dialog) return;
		if (next) dialog.querySelector("input")?.focus();
		else dialog.querySelector("button")?.focus();
	},
	{ flush: "post" },
);
watch(
	message,
	(warning) => {
		const dialog = panel.value?.parentElement;
		if (warning && dialog) dialog.scrollTop = 0;
	},
	{ flush: "post" },
);
function edit() {
	hideError.value = true;
	issue.value = undefined;
}
function choose(next?: Action) {
	visible.value = {};
	edit();
	action.value = next;
}
async function run(operation: () => Promise<void>) {
	if (busy.value) return;
	working.value = true;
	issue.value = undefined;
	hideError.value = false;
	try {
		await operation();
		if (props.member) await props.onLogout();
	} catch {
		issue.value = "failed";
	} finally {
		working.value = false;
	}
}
function credentialIssue(action: Action, username: string, password: string, confirmation: string): Issue | undefined {
	if (action === "bind") return;
	if (action !== "change" && !MemberUsernameSchema.safeParse(username).success) return "usernameRule";
	if (
		!MemberPasswordSchema.safeParse(password).success ||
		(username && password.toLowerCase().includes(username.toLowerCase()))
	)
		return "passwordRule";
	if (password !== confirmation) return "mismatch";
}

async function submit(event: Event) {
	event.preventDefault();
	const { member, onComplete, onUpdate } = props;
	const selected = action.value;
	if (busy.value || !selected) return;
	const form = event.currentTarget as HTMLFormElement;
	const data = new FormData(form);
	const username = String(data.get("username") ?? (selected === "change" ? member?.username : "") ?? "").trim();
	const password = String(data.get("password") ?? "");
	const confirm_password = String(data.get("confirm_password") ?? "");
	const current_password = String(data.get("current_password") ?? "");
	issue.value = credentialIssue(selected, username, password, confirm_password);
	if (issue.value) return;
	for (const field of form.querySelectorAll<HTMLInputElement>("input[data-secret]")) field.value = "";
	visible.value = {};
	await run(async () => {
		switch (selected) {
			case "bind":
				return onComplete({ action: selected, username, password });
			case "set":
				return onUpdate?.({ action: selected, username, password, confirm_password });
			case "change":
				return onUpdate?.({ action: selected, current_password, password, confirm_password });
		}
	});
}
function close(open: boolean) {
	if (!open && !busy.value) void props.onLogout().catch(() => undefined);
}
</script>

<template>
	<DialogRoot :open="true" @update:open="close">
		<DialogPortal>
			<DialogOverlay
				class="fixed inset-0 z-50 grid grid-rows-[minmax(0,1fr)] place-items-center bg-[var(--kit-overlay)] p-4"
			>
				<DialogContent
					class="relative max-h-full w-full max-w-md overflow-y-auto rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-5 text-[var(--kit-fg)] sm:p-6 shadow-[var(--kit-shadow)]"
					@interact-outside="(event: Event) => event.preventDefault()"
					@escape-key-down="(event: Event) => busy && event.preventDefault()"
				>
					<div ref="panel">
						<DialogTitle class="pr-8 text-[length:var(--kit-text-heading)] font-semibold">
							{{ t(member ? "onboarding.security" : "onboarding.title") }}
						</DialogTitle>
						<DialogDescription
							class="mt-2 mb-5 leading-relaxed break-words text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]"
							:class="{ 'text-balance': !member || member.has_password }"
						>
							{{ member ? (member.has_password ? member.username : t("onboarding.optional")) : t("onboarding.description") }}
						</DialogDescription>
						<p v-if="member?.has_password && member.oidc_bound !== undefined" class="mb-3">
							{{ t(member.oidc_bound ? "onboarding.bound" : "onboarding.unbound") }}
						</p>
						<ErrorState v-if="message" :hide-heading="action === 'bind'" :message="message" />
						<form v-if="action" :key="action" :class="{ 'mt-6': action === 'bind' && message }" :aria-busy="busy" @submit="submit" @input="edit">
							<fieldset :disabled="busy" class="space-y-3 text-[length:var(--kit-text-label)]">
								<legend class="mb-2 font-medium">{{ t("onboarding." + action) }}</legend>
								<label v-if="action !== 'change'" class="block">
									{{ t("username") }}
									<input
										name="username"
										:autocomplete="action === 'set' ? 'off' : 'username'"
										required
										:class="fieldClass"
									/>
								</label>
								<p v-if="action === 'set'" class="text-[var(--kit-fg-muted)]">
									{{ t("onboarding.usernameRule") }}
								</p>
								<div v-for="field in secrets" :key="field.name">
									<label :for="field.name">{{ field.label }}</label>
									<div class="relative">
										<input
											:id="field.name"
											:name="field.name"
											data-secret=""
											:type="visible[field.name] ? 'text' : 'password'"
											:autocomplete="field.current ? 'current-password' : 'new-password'"
											:maxlength="field.current ? 128 : undefined"
											required
											:class="[fieldClass, 'pr-12']"
										/>
										<button
											type="button"
											class="absolute inset-y-0 right-0 grid w-11 place-items-center"
											:aria-label="t(visible[field.name] ? 'hidePassword' : 'showPassword') + ' · ' + field.label"
											:aria-pressed="!!visible[field.name]"
											@click="visible[field.name] = !visible[field.name]"
										>
											<svg
												aria-hidden="true"
												class="size-5"
												viewBox="0 0 24 24"
												stroke="currentColor"
												fill="none"
												stroke-width="1.5"
											>
												<path d="M2 12Q12 -3 22 12Q12 27 2 12Z" />
												<circle cx="12" cy="12" r="3" />
												<path v-if="visible[field.name]" d="M3 3L21 21" />
											</svg>
										</button>
									</div>
									<p v-if="field.name === 'password' && !field.current" class="mt-3 text-[var(--kit-fg-muted)]">
										{{ t("onboarding.passwordRule") }}
									</p>
								</div>
								<button type="submit" :class="primary">
									{{ busy ? t("processing") : t("onboarding." + submitLabel) }}
								</button>
							</fieldset>
						</form>
						<div v-else class="space-y-3">
							<template v-if="member">
								<button
									v-if="onUpdate"
									type="button"
									:disabled="busy"
									:class="primary"
									@click="choose(member.has_password ? 'change' : 'set')"
								>
									{{ t(member.has_password ? "onboarding.change" : "onboarding.set") }}
								</button>
								<button v-for="source in onLink ? (linkSources ?? [undefined]) : []" :key="source?.id ?? 'legacy'" type="button" :disabled="busy" :class="secondary" @click="run(() => onLink!(source?.id))">
									{{ t("onboarding.link") }} {{ source?.label }}
								</button>
							</template>
							<template v-else>
								<button type="button" :disabled="busy" :class="primary" :aria-describedby="noticeId" @click="run(() => onComplete({ action: 'enter' }))">
									{{ busy ? t("processing") : t("onboarding.enter") }}
								</button>
								<button type="button" :disabled="busy" :class="secondary" @click="choose('bind')">
									{{ t("onboarding.bind") }}
								</button>
								<p :id="noticeId" class="border-t border-[var(--kit-border)] pt-3 text-balance text-[length:var(--kit-text-label)] leading-relaxed text-[var(--kit-fg-muted)]">{{ t("onboarding.warning") }}</p>
							</template>
						</div>
						<button v-if="action" type="button" :disabled="busy" class="mt-3" :class="secondary" @click="choose()">
							{{ t("onboarding.back") }}
						</button>
						<DialogClose as-child>
							<button type="button" :disabled="busy" :aria-label="t('onboarding.cancel')" class="absolute top-3 right-3 grid size-11 place-items-center rounded-[var(--kit-radius-sm)] text-xl text-[var(--kit-fg-muted)] hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]">
								×
							</button>
						</DialogClose>
					</div>
				</DialogContent>
			</DialogOverlay>
		</DialogPortal>
	</DialogRoot>
</template>
