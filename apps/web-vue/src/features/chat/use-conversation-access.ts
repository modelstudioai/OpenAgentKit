import { useChat } from "@openagentkit/sdk/chat/hooks-vue";
import type { ChatProvider } from "@openagentkit/sdk/providers";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { useSessionDetails } from "@openagentkit/sdk/sessions/hooks-vue";
import { computed, type MaybeRefOrGetter, onScopeDispose, type Ref, shallowRef, toValue, watch } from "vue";
import { subscribeRefreshOnFocus } from "../../lib/refresh-on-focus.ts";

export function useConversationAccess({
	client,
	provider,
	sessionId,
	reloadDirectory,
}: {
	client: KitClient;
	provider: MaybeRefOrGetter<ChatProvider>;
	sessionId: Readonly<Ref<string | null>>;
	reloadDirectory: () => void;
}) {
	const details = useSessionDetails(() => ({ client, sessionId: sessionId.value }));
	const sessionDetail = computed(() => {
		const { data, error } = details.snapshot.value;
		return !error && data?.session_id === sessionId.value ? data : null;
	});
	const historyOnly = computed(() => sessionDetail.value?.history_only === true);
	const revocation = shallowRef<{ sessionId: string } | null>(null);
	const blocked = computed(() => (revocation.value?.sessionId === sessionId.value ? revocation.value : null));
	const chat = useChat(() => ({
		sessionId: blocked.value ? null : (sessionDetail.value?.session_id ?? null),
		provider: toValue(provider),
		historyOnly: historyOnly.value,
	}));
	const streamRevoked = computed(
		() =>
			chat.snapshot.value.sessionId === sessionId.value &&
			(chat.streamError.value?.code === "forbidden" || chat.streamError.value?.code === "not_found"),
	);
	const revoked = computed(() => streamRevoked.value || blocked.value !== null);
	const readableSessionId = computed(() => (revoked.value ? null : (sessionDetail.value?.session_id ?? null)));
	let attemptedSession: string | null = null;

	async function reloadAccess(automatic: boolean) {
		const previous = blocked.value;
		const fresh = await details.reload();
		if (!previous || blocked.value !== previous || fresh?.session_id !== previous.sessionId) return;
		if (automatic && !fresh.history_only && attemptedSession === previous.sessionId) return;
		attemptedSession = previous.sessionId;
		revocation.value = null;
	}

	function refreshAccess(automatic = false) {
		reloadDirectory();
		void reloadAccess(automatic);
	}

	watch([sessionDetail, () => chat.snapshot.value.sessionId], ([detail, subscribedId]) => {
		if (detail?.session_id === subscribedId) chat.setMessageFiles(detail?.message_files ?? null);
	});
	watch([sessionId, chat.connected], ([id, connected]) => {
		if (revocation.value?.sessionId !== id) revocation.value = null;
		if (connected || attemptedSession !== id) attemptedSession = null;
	});
	watch(streamRevoked, (value) => {
		if (value && sessionId.value && !blocked.value) revocation.value = { sessionId: sessionId.value };
	});
	watch(blocked, (value) => {
		if (value) refreshAccess(true);
	});
	onScopeDispose(
		subscribeRefreshOnFocus(() => {
			if (blocked.value) refreshAccess();
			else void details.reload();
		}),
	);

	return {
		chat,
		sessionDetail,
		detailError: computed(() => details.snapshot.value.error),
		historyOnly,
		revoked,
		readableSessionId,
		refreshAccess,
	};
}
