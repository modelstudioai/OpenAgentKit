<script setup lang="ts">
import { ErrorState, PreviewIcon } from "@openagentpack/kit-chat-ui-vue";
import { computed, nextTick, ref } from "vue";
import { setLocale, useLocale, useTranslation } from "../../i18n/index.ts";
import { type Register, type RegistrationIssue, registerMember } from "./registration.ts";

const props = defineProps<{
	pending: boolean;
	error: string | null;
	invalidCredentials: boolean;
	onRegister?: Register;
	onLogin?: (input: { username: string; password: string }) => Promise<void>;
	sources?: readonly { id: string; label: string }[];
	onOidcLogin?: (id?: string) => Promise<void>;
}>();

const fieldClass =
	"block min-h-11 w-full min-w-0 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] px-3 py-2.5 text-[length:var(--kit-text-heading)] transition-colors placeholder:text-[length:var(--kit-text-base)] placeholder:text-[var(--kit-fg-muted)] focus-visible:border-[var(--kit-focus)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:opacity-50";
const buttonClass =
	"flex min-h-11 w-full items-center justify-center gap-2 rounded-[var(--kit-radius-sm)] px-4 py-2.5 text-[length:var(--kit-text-base)] font-medium transition-opacity enabled:hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50";
const primaryButtonClass = `${buttonClass} bg-[var(--kit-accent)] text-[var(--kit-accent-fg)]`;

const { t } = useTranslation(["auth", "common"]);
const locale = useLocale();
const nextLocale = computed(() => (locale.value === "en" ? "zh-CN" : "en"));
const nextLabel = computed(() =>
	t(nextLocale.value === "en" ? "common:languageSwitcher.en" : "common:languageSwitcher.zh"),
);
const username = ref("");
const form = ref<HTMLFormElement>();
const secrets = ref({ password: "", confirm_password: "" });
const visible = ref({ password: false, confirm_password: false });
const view = ref<"login" | "register" | "success" | "back">("login");
const issue = ref<RegistrationIssue>();
const submitting = ref(false);
const busy = computed(() => props.pending || submitting.value);
const canRegister = computed(() => !!(props.onLogin && props.onRegister));
const registering = computed(() => canRegister.value && view.value === "register");
const fields = computed(() =>
	registering.value ? (["password", "confirm_password"] as const) : (["password"] as const),
);
const hintClass = "mt-1.5 text-[length:var(--kit-text-caption)] leading-relaxed text-[var(--kit-fg-muted)]";

function resetSecrets() {
	secrets.value = { password: "", confirm_password: "" };
	visible.value = { password: false, confirm_password: false };
}

function switchTo(next: typeof view.value) {
	view.value = next;
	issue.value = undefined;
	resetSecrets();
	void nextTick(() =>
		form.value?.querySelector<HTMLInputElement>(next === "success" ? "#login-password" : "#login-username")?.focus(),
	);
}

async function submit(event: Event) {
	event.preventDefault();
	if (busy.value || !props.onLogin) return;
	if (registering.value && props.onRegister) {
		submitting.value = true;
		try {
			issue.value = await registerMember(props.onRegister, { username: username.value, ...secrets.value });
			if (issue.value) return;
			username.value = username.value.trim().toLowerCase();
			switchTo("success");
		} finally {
			submitting.value = false;
		}
		return;
	}
	view.value = "login";
	await props
		.onLogin({ username: username.value.trim(), password: secrets.value.password })
		.catch(() => undefined)
		.finally(resetSecrets);
}

function beginSso(id?: string) {
	if (busy.value) return;
	view.value = "login";
	resetSecrets();
	void props.onOidcLogin?.(id).catch(() => undefined);
}
</script>

<template>
	<main class="grid h-full min-w-0 grid-rows-[auto_minmax(0,1fr)]">
		<header class="flex min-h-16 items-start justify-end px-4 pt-4 sm:px-6 sm:pt-6">
			<button
				type="button"
				:aria-label="t('common:languageSwitcher.switchTo', { language: nextLabel })"
				class="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] motion-reduce:transition-none"
				@click="setLocale(nextLocale)"
			>
				<svg
					aria-hidden="true"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
					class="size-3.5"
				>
					<circle cx="12" cy="12" r="9" />
					<path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
				</svg>
				<span>{{ nextLabel }}</span>
			</button>
		</header>
		<!-- 表单独立滚动，底部留白在视口变矮时收起。 -->
		<div class="flex min-h-0 min-w-0 flex-col overflow-y-auto px-4 after:h-16 sm:px-6">
			<form ref="form"
				aria-labelledby="member-login-heading"
				class="m-auto w-full min-w-0 max-w-md shrink-0 space-y-6 rounded-[var(--kit-radius)] bg-[var(--kit-surface)] py-6 sm:py-8 [&>[role=alert]]:mx-auto [&>[role=alert]]:max-w-sm [&>[role=alert]]:rounded-[var(--kit-radius-sm)] [&>[role=alert]]:px-3 [&>[role=alert]]:py-2.5"
				@submit="submit"
			>
				<header class="text-center">
					<h1 id="member-login-heading" :class="registering ? 'text-3xl font-medium leading-snug' : 'mx-auto w-fit whitespace-nowrap text-4xl font-medium leading-snug'">
						{{ t(registering ? "registration.title" : "heading") }}
					</h1>
					<p v-if="registering || view==='success' || (!onLogin && !onOidcLogin)" role="status" class="mt-3 text-[length:var(--kit-text-label)] leading-6 text-[var(--kit-fg-muted)]">
						{{ t(registering ? "registration.description" : view==="success" ? "registration.success" : "noLogin") }}
					</p>
				</header>
				<ErrorState v-if="issue" hide-heading :message="t(issue)" />
				<ErrorState
					v-else-if="view==='login' && (invalidCredentials || error)"
					hide-heading
					:message="invalidCredentials ? t('common:serverErrors.invalidCredentials') : error ?? ''"
				/>
				<fieldset :key="view==='register'?'register':'login'" :disabled="busy" class="mx-auto w-full min-w-0 max-w-sm space-y-5">
					<legend class="sr-only">{{ t(registering ? "registration.title":"legend") }}</legend>
					<template v-if="onLogin">
						<div>
							<label for="login-username" :class="registering ? 'text-[length:var(--kit-text-label)] font-medium' : 'sr-only'">
								{{ t("username") }}
							</label>
							<input
								id="login-username"
								v-model="username"
								name="username" :placeholder="t('usernamePlaceholder')"
								:aria-describedby="registering ? 'username-hint' : undefined"
								autocomplete="username"
								required
								maxlength="32"
								:class="fieldClass"
							/>
							<p v-if="registering" id="username-hint" :class="hintClass">{{ t("registration.usernameHint") }}</p>
						</div>
						<div v-for="field in fields" :key="field">
							<label :for="'login-'+field" :class="registering ? 'text-[length:var(--kit-text-label)] font-medium' : 'sr-only'">
								{{ t(field==="password"?"password":"onboarding.confirm") }}
							</label>
							<div class="relative">
								<input
									:id="'login-'+field"
									v-model="secrets[field]"
									:name="field" :placeholder="t(field === 'password' ? 'passwordPlaceholder' : 'onboarding.confirm')"
									:aria-describedby="registering && field==='password'?'password-hint':undefined"
									:type="visible[field] ? 'text' : 'password'"
									:autocomplete="registering?'new-password':'current-password'"
									required
									:maxlength="registering?32:128"
									:class="[fieldClass, 'pr-12']"
								/>
								<button
									type="button"
									:aria-label="t(visible[field] ? 'hidePassword' : 'showPassword') + (field === 'confirm_password' ? ' · '+ t('onboarding.confirm') : '')"
									:aria-pressed="visible[field]"
									@click="visible[field] = !visible[field]"
									class="absolute inset-y-0 right-0 grid w-11 cursor-pointer place-items-center rounded-[var(--kit-radius-sm)] text-[var(--kit-fg-muted)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed"
								>
									<span class="relative">
										<PreviewIcon :size="20" />
										<span v-if="visible[field]" aria-hidden="true" class="absolute inset-x-0 top-1/2 h-px rotate-45 bg-current" />
									</span>
								</button>
							</div>
							<p v-if="registering && field==='password'" id="password-hint" :class="hintClass">{{ t("registration.passwordHint") }}</p>
						</div>
					</template>
					<button
						v-if="onLogin"
						type="submit"
						:aria-busy="busy"
						:class="primaryButtonClass"
					>
						<span
							v-if="busy"
							aria-hidden="true"
							class="h-1.5 w-1.5 rounded-full bg-current motion-safe:animate-pulse"
						/>
						{{ t(busy ? "processing" : registering ? "registration.submit" : onOidcLogin ? "passwordSubmit" : "submit") }}
					</button>
					<button
						v-if="!registering && onOidcLogin"
						v-for="source in sources ?? [undefined]"
						:key="source?.id ?? 'legacy'"
						type="button"
						:aria-busy="busy"
						:class="onLogin ? [buttonClass, 'border border-[var(--kit-border)] text-[var(--kit-fg)]'] : primaryButtonClass"
						@click="beginSso(source?.id)"
					>
						{{ source?.label ?? t("oidcSubmit") }}
					</button>
					<p v-if="canRegister" class="text-center text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]">
						<span v-if="!registering">{{ t("registration.prompt") }}</span>
						<button type="button" class="cursor-pointer px-1 py-1 font-medium text-[var(--kit-fg)] underline-offset-4 hover:underline disabled:cursor-not-allowed" @click="switchTo(registering?'back':'register')">{{ t(registering ? "registration.back" : "registration.open") }}</button>
					</p>
				</fieldset>
			</form>
		</div>
	</main>
</template>
