<script setup lang="ts">
import type { MemberAuthController } from "@openagentkit/sdk/auth";
import { useMemberAuth } from "@openagentkit/sdk/auth/hooks-vue";
import { ErrorState } from "@openagentpack/kit-chat-ui-vue";
import { computed, ref, watch } from "vue";
import { useLocale, useTranslation } from "../../i18n/index.ts";
import { resolveServerErrorMessage } from "../../i18n/server-error.ts";
import { InvalidMemberCredentials } from "../../lib/backend.ts";
import { createLoginActions } from "./browser-session.ts";
import { linkEnterpriseAccount } from "./desktop-session.ts";
import MemberLoginForm from "./member-login-form.vue";
import OidcOnboardingDialog from "./oidc-onboarding-dialog.vue";

const props = defineProps<{ controller: MemberAuthController }>();
const { t } = useTranslation("auth");
const { snapshot, logout } = useMemberAuth(() => props.controller);
const actions = computed(() => createLoginActions(props.controller));
const locale = useLocale();
const loginError = computed(() => {
	// 翻译读取 i18next 当前语言，订阅切换以更新已显示的错误。
	void locale.value;
	return resolveServerErrorMessage(snapshot.value.errorDetail) ?? snapshot.value.error;
});
const security = ref(false);
const dismissed = ref<string | null>(null);
const canLink = computed(
	() =>
		props.controller.mode === "oidc" &&
		snapshot.value.member?.has_password &&
		snapshot.value.member.oidc_bound === false,
);
const available = computed(() => {
	const { member, status } = snapshot.value;
	return (
		status === "signed-in" &&
		member &&
		props.controller.passwordLogin &&
		(props.controller.updatePassword || canLink.value) &&
		(member.has_password || (member.has_password === false && member.oidc_bound))
	);
});
watch(loginError, (error) => {
	if (!error) dismissed.value = null;
});
watch(available, (value) => {
	if (!value) security.value = false;
});
function showSecurity() {
	security.value = true;
}
async function closeSecurity() {
	dismissed.value = loginError.value;
	security.value = false;
}
async function link(sourceId?: string) {
	await linkEnterpriseAccount(props.controller, sourceId);
}
function beginLogin(id?: string) {
	const login = props.controller.loginWithSource;
	return actions.value.loginWithOidc(id && login ? () => login(id) : undefined);
}
</script>

<template>
	<!-- 恢复登录期间不渲染任何 landing：刷新时整页留空，由恢复完成后的首个状态直接接管。 -->
	<template v-if="snapshot.status !== 'checking'">
		<template v-if="snapshot.client && (snapshot.status === 'signed-in' || snapshot.status === 'anonymous')">
			<ErrorState v-if="!snapshot.chatProvider" :message="t('missingProvider')" />
			<!-- 身份 generation 变化时整棵业务视图重挂载：旧会话、草稿、附件不进入新身份。 -->
			<div v-else :key="snapshot.generation" class="h-full min-h-0">
				<slot
					:member="snapshot.member"
					:on-security="available ? showSecurity : undefined"
					:on-logout="actions.logout"
					:client="snapshot.client"
					:chatProvider="snapshot.chatProvider"
				/>
				<OidcOnboardingDialog
					v-if="security && available && snapshot.member"
					:member="snapshot.member"
					:pending="snapshot.pending"
					:error="loginError !== dismissed ? loginError : null"
					:on-complete="controller.completeOidcOnboarding"
					:on-update="controller.updatePassword"
					:link-sources="controller.loginSources"
					:on-link="canLink ? link : undefined"
					:on-logout="closeSecurity"
				/>
				<div
					v-else-if="snapshot.status === 'signed-in' && loginError && loginError !== dismissed"
					class="fixed inset-x-4 top-4 z-50 mx-auto flex max-w-md items-center gap-2 rounded-[var(--kit-radius)] bg-[var(--kit-surface)] p-3 shadow-[var(--kit-shadow)]"
				>
					<ErrorState :message="loginError" />
					<button type="button" class="min-h-11 shrink-0 px-2" @click="dismissed = loginError">
						{{ t("onboarding.close") }}
					</button>
				</div>
			</div>
		</template>
		<OidcOnboardingDialog
			v-else-if="snapshot.status === 'onboarding'"
			:pending="snapshot.pending"
			:error="loginError"
			:on-complete="controller.completeOidcOnboarding"
			:on-logout="logout"
		/>
		<MemberLoginForm
			v-else
			:pending="snapshot.pending"
			:error="loginError"
			:invalid-credentials="snapshot.errorDetail instanceof InvalidMemberCredentials"
			:on-register="controller.register"
			:on-login="controller.passwordLogin ? actions.login : undefined"
			:sources="controller.loginSources"
			:on-oidc-login="controller.mode === 'oidc' ? beginLogin : undefined"
		/>
	</template>
</template>
