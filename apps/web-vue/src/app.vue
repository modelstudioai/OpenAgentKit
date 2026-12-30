<script setup lang="ts">
import type { MemberAuthController } from "@openagentkit/sdk/auth";
import { ArtifactPreviewProvider, ErrorState } from "@openagentpack/kit-chat-ui-vue";
import { watch } from "vue";
import MemberAuthGate from "./features/auth/member-auth-gate.vue";
import WorkspaceShell from "./features/workspace/workspace-shell.vue";
import ChatUILocaleBridge from "./i18n/chat-ui-bridge.vue";
import type { Branding } from "./lib/branding.ts";
import { canPreviewSessionArtifact } from "./lib/session-artifacts.ts";

const props = defineProps<{
	controller: MemberAuthController | null;
	baseUrl?: string;
	branding: Branding;
	bootstrapError?: string | null;
}>();

watch(
	() => props.branding.productName,
	(productName) => {
		document.title = productName.trim() || "OpenAgentKit";
	},
	{ immediate: true },
);

function reload() {
	window.location.reload();
}
</script>

<template>
	<ChatUILocaleBridge>
		<ArtifactPreviewProvider :can-preview="canPreviewSessionArtifact">
		<main v-if="bootstrapError" class="p-6">
			<ErrorState :message="bootstrapError" :on-retry="reload" />
		</main>
		<MemberAuthGate v-else-if="controller" :controller="controller">
			<template #default="{ member, onLogout, onSecurity, client, chatProvider }">
				<WorkspaceShell
					v-if="client && chatProvider"
					:member="member"
					:base-url="baseUrl"
					:on-security="onSecurity"
					:client="client"
					:chat-provider="chatProvider"
					:branding="branding"
					@logout="onLogout"
				/>
			</template>
		</MemberAuthGate>
		</ArtifactPreviewProvider>
	</ChatUILocaleBridge>
</template>
