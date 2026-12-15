<script setup lang="ts">
import { ErrorState } from "@openagentpack/kit-chat-ui-vue";
import { computed, ref } from "vue";
import { setLocale, useLocale, useTranslation } from "../../i18n/index.ts";

const props = defineProps<{
	pending: boolean;
	error: string | null;
	onLogin?: (input: { username: string; password: string }) => Promise<void>;
	onOidcLogin?: () => Promise<void>;
	onRetry: () => Promise<void>;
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
const password = ref("");
const revealPassword = ref(false);

function submit(event: Event) {
	event.preventDefault();
	if (props.pending || !props.onLogin) return;
	void props
		.onLogin({ username: username.value.trim(), password: password.value })
		.catch(() => undefined)
		.finally(() => {
			password.value = "";
			revealPassword.value = false;
		});
}

function beginSso() {
	if (!props.pending) void props.onOidcLogin?.().catch(() => undefined);
}

function retry() {
	if (props.pending) return;
	void props.onRetry().catch(() => undefined);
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
			<form
				aria-labelledby="member-login-heading"
				class="m-auto w-full min-w-0 max-w-md shrink-0 space-y-6 rounded-[var(--kit-radius)] bg-[var(--kit-surface)] py-6 sm:py-8"
				@submit="submit"
			>
				<header class="text-center">
					<h1 id="member-login-heading" class="mx-auto w-fit whitespace-nowrap text-4xl font-medium leading-snug">
						{{ t("heading") }}
					</h1>
				</header>
				<ErrorState
					v-if="error"
					:message="error"
					:on-retry="pending ? undefined : retry"
				/>
				<fieldset :disabled="pending" class="mx-auto w-full min-w-0 max-w-sm space-y-5">
					<legend class="sr-only">{{ t("legend") }}</legend>
					<template v-if="onLogin">
						<div>
							<label for="login-username" class="sr-only">
								{{ t("username") }}
							</label>
							<input
								id="login-username"
								v-model="username"
								name="username"
								autocomplete="username"
								required
								maxlength="32"
								:placeholder="t('usernamePlaceholder')"
								:class="fieldClass"
							/>
						</div>
						<div class="relative">
							<label for="login-password" class="sr-only">
								{{ t("password") }}
							</label>
							<input
								id="login-password"
								v-model="password"
								name="password"
								:type="revealPassword ? 'text' : 'password'"
								autocomplete="current-password"
								required
								maxlength="128"
								:placeholder="t('passwordPlaceholder')"
								class="pr-11"
								:class="fieldClass"
							/>
							<button
								type="button"
								:aria-label="t(revealPassword ? 'hidePassword' : 'showPassword')"
								:aria-pressed="revealPassword"
								class="absolute inset-y-0 right-0 grid w-11 cursor-pointer place-items-center rounded-r-[var(--kit-radius-sm)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50"
								@click="revealPassword = !revealPassword"
							>
								<svg
									aria-hidden="true"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									stroke-width="1.5"
									stroke-linecap="round"
									stroke-linejoin="round"
									class="size-4.5"
								>
									<template v-if="revealPassword">
										<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
										<path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
										<path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
										<path d="m2 2 20 20" />
									</template>
									<template v-else>
										<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
										<circle cx="12" cy="12" r="3" />
									</template>
								</svg>
							</button>
						</div>
					</template>
					<button
						v-if="onLogin"
						type="submit"
						:aria-busy="pending"
						:class="primaryButtonClass"
					>
						{{ t(pending ? "processing" : onOidcLogin ? "passwordSubmit" : "submit") }}
					</button>
					<button
						v-if="onOidcLogin"
						type="button"
						:aria-busy="pending"
						:class="onLogin ? [buttonClass, 'border border-[var(--kit-border)] text-[var(--kit-fg)]'] : primaryButtonClass"
						@click="beginSso"
					>
						{{ t("oidcSubmit") }}
					</button>
				</fieldset>
			</form>
		</div>
	</main>
</template>
