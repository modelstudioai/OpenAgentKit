<script setup lang="ts">
import type { ClarificationCall, ClarificationResponse } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { watchClarifications } from "@openagentkit/sdk/sessions";
import { ClarificationCard } from "@openagentpack/kit-chat-ui-vue";
import { shallowRef, watch } from "vue";

const props = defineProps<{ client: KitClient; sessionId: string }>();
const pending = shallowRef<ClarificationCall[]>([]);
watch(
	() => [props.client, props.sessionId] as const,
	([client, id], _, onCleanup) => {
		pending.value = [];
		onCleanup(
			watchClarifications(client, id, (calls) => {
				pending.value = calls;
			}),
		);
	},
	{ immediate: true },
);

async function respond(response: ClarificationResponse) {
	await props.client.submitClarification(props.sessionId, response);
}
</script>

<template>
	<div v-if="pending.length" class="peer/clarification mb-2 grid max-h-[calc(var(--kit-viewport-height,100dvh)*0.55)] w-full min-w-0 auto-rows-max gap-2 overflow-y-auto overscroll-contain">
		<ClarificationCard v-for="call in pending" :key="call.request_event_id" :call="call" :on-response="respond" />
	</div>
</template>
