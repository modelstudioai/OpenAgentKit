<script setup lang="ts">
import type { MemberAuthController } from "@openagentkit/sdk/auth";
import { useMemberAuth } from "@openagentkit/sdk/auth/hooks-vue";
import { ErrorState } from "@openagentpack/kit-chat-ui-vue";
import { computed } from "vue";
import { useLocale, useTranslation } from "../../i18n/index.ts";
import { resolveServerErrorMessage } from "../../i18n/server-error.ts";
import { InvalidMemberCredentials } from "../../lib/backend.ts";
import { createLoginActions } from "./browser-session.ts";
import MemberLoginForm from "./member-login-form.vue";
import OidcOnboardingDialog from "./oidc-onboarding-dialog.vue";

const props = defineProps<{ controller: MemberAuthController }>();
const { t } = useTranslation("auth");
const { snapshot, logout, retry } = useMemberAuth(() => props.controller);
const actions = computed(() => createLoginActions(props.controller));
const locale = useLocale();
const loginError = computed(() => {
	// 翻译读取 i18next 当前语言，订阅切换以更新已显示的错误。
	void locale.value;
	return resolveServerErrorMessage(snapshot.value.errorDetail) ?? snapshot.value.error;
});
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
					:on-logout="actions.logout"
					:client="snapshot.client"
					:chatProvider="snapshot.chatProvider"
				/>
			</div>
		</template>
		<OidcOnboardingDialog
			v-else-if="snapshot.status === 'onboarding'"
			:pending="snapshot.pending"
			:error="loginError"
			:on-retry="!snapshot.errorDetail || snapshot.errorDetail.retryable ? retry : undefined"
			:on-complete="controller.completeOidcOnboarding"
			:on-logout="logout"
		/>
		<MemberLoginForm
			v-else
			:pending="snapshot.pending"
			:error="loginError"
			:invalid-credentials="snapshot.errorDetail instanceof InvalidMemberCredentials"
			:on-login="controller.passwordLogin ? actions.login : undefined"
			:on-oidc-login="controller.mode === 'oidc' ? actions.loginWithOidc : undefined"
		/>
	</template>
</template>
