<script setup lang="ts">
import type { MemberAuthController } from "@openagentkit/sdk/auth";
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
import { ref } from "vue";
import { useTranslation } from "../../i18n/index.ts";

const props = defineProps<{
	pending: boolean;
	error: string | null;
	onComplete: MemberAuthController["completeOidcOnboarding"];
	onLogout: () => Promise<void>;
	onRetry?: () => Promise<void>;
}>();
const { t } = useTranslation("auth");
const username = ref("");
const password = ref("");
const fieldClass =
	"mt-1 block min-h-11 w-full rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] px-3 text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]";
const buttonClass =
	"min-h-11 w-full rounded-[var(--kit-radius-sm)] px-3 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:opacity-50";

function bind() {
	if (props.pending) return;
	const value = password.value;
	password.value = "";
	void props.onComplete({ action: "bind", username: username.value.trim(), password: value }).catch(() => undefined);
}
function close(open: boolean) {
	if (!open && !props.pending) void props.onLogout().catch(() => undefined);
}
</script>

<template>
	<DialogRoot :open="true" @update:open="close">
		<DialogPortal>
			<DialogOverlay class="fixed inset-0 z-50 grid place-items-center bg-[var(--kit-overlay)] p-4">
				<DialogContent
					class="relative max-h-full w-full max-w-md overflow-y-auto rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-6 shadow-[var(--kit-shadow)]"
					@interact-outside="(event: Event) => event.preventDefault()"
					@escape-key-down="(event: Event) => pending && event.preventDefault()"
				>
					<DialogTitle class="pr-10 text-[length:var(--kit-text-heading)] font-semibold">{{ t("onboarding.title") }}</DialogTitle>
					<DialogDescription class="my-3 text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]">
						{{ t("onboarding.description") }}
					</DialogDescription>
					<ErrorState v-if="error" :message="error" :on-retry="!pending ? onRetry : undefined" />
					<form :aria-busy="pending" @submit.prevent="bind">
						<fieldset :disabled="pending" class="space-y-3 text-[length:var(--kit-text-label)]">
							<legend class="sr-only">{{ t("legend") }}</legend>
							<label class="block">
								{{ t("username") }}
								<input v-model="username" :class="fieldClass" name="username" autocomplete="username" maxlength="32" required />
							</label>
							<label class="block">
								{{ t("password") }}
								<input v-model="password" :class="fieldClass" name="password" type="password" autocomplete="current-password" maxlength="128" required />
							</label>
							<button type="submit" :class="[buttonClass, 'bg-[var(--kit-accent)] text-[var(--kit-accent-fg)]']">
								{{ t("onboarding.bind") }}
							</button>
							<button type="button" :class="[buttonClass, 'border border-[var(--kit-border)]']"
								@click="onComplete({ action: 'skip' }).catch(() => undefined)">
								{{ t("onboarding.skip") }}
							</button>
						</fieldset>
					</form>
					<DialogClose as-child>
						<button
							type="button"
							:aria-label="t('logout')"
							:title="t('logout')"
							:disabled="pending"
							class="absolute top-2 right-2 grid size-11 place-items-center rounded-[var(--kit-radius-sm)] text-[var(--kit-fg-muted)] hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]"
						>
							<svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
								<path d="m6 6 12 12M6 18 18 6" stroke-linecap="round" />
							</svg>
						</button>
					</DialogClose>
				</DialogContent>
			</DialogOverlay>
		</DialogPortal>
	</DialogRoot>
</template>
