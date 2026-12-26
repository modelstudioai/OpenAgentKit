import type { LocalToolCall } from "@openagentkit/sdk/protocol";
import type { LocalToolsState } from "@openagentkit/sdk/sessions";
import { computed, onScopeDispose, shallowRef, toRaw, watch } from "vue";
import { useTranslation } from "../../i18n/index.ts";
import type { LocalWorkspace } from "../../lib/local-tools.ts";

type Scope = "turn" | "session";

/** 菜单和待办共用风险提示。确认仅适用于打开弹窗时的绑定与请求，不可移交给下一次调用。 */
export function useLocalPermission(props: {
	workspace: LocalWorkspace;
	state: LocalToolsState;
	locked?: boolean;
	call?: LocalToolCall;
}) {
	const { t } = useTranslation("chat");
	const pending = shallowRef<{ mode: Scope; onConfirm: () => void }>();
	const canGrant = computed(() => {
		const { connected, enabled, busy, running, awaitingConnection, error, errorCode } = props.state;
		return (
			connected &&
			enabled &&
			!props.locked &&
			!busy &&
			!running &&
			!awaitingConnection &&
			!error &&
			!errorCode &&
			props.call === props.state.pending
		);
	});
	const cancel = () => {
		pending.value = undefined;
	};
	watch([() => props.workspace, () => props.state.ids, () => props.call, canGrant], cancel);
	onScopeDispose(cancel);

	function request(mode: Scope) {
		if (!canGrant.value) return;
		const controller = props.workspace.controller;
		const ids = toRaw(props.state.ids);
		const call = toRaw(props.call);
		function onConfirm() {
			if (pending.value?.onConfirm !== onConfirm) return;
			cancel();
			const latest = controller.getSnapshot();
			if (!canGrant.value || latest.ids !== ids || latest.pending !== call) return;
			if (call) void controller.decide(mode, call);
			else controller.setPermission(mode);
		}
		pending.value = { mode, onConfirm };
	}

	const confirmation = computed(() => {
		if (!pending.value) return;
		const { mode, onConfirm } = pending.value;
		return {
			title: t(mode === "turn" ? "localTools.confirmTurn" : "localTools.confirmSession"),
			body: [
				t(`localTools.${mode}Hint`),
				t("localTools.grantScope"),
				t("localTools.warning"),
				t("localTools.protectedNote"),
			].join("\n\n"),
			confirmLabel: t(mode === "turn" ? "localTools.allowTurn" : "localTools.allowSession"),
			danger: false,
			onConfirm,
			onCancel: cancel,
		};
	});
	return { canGrant, request, confirmation };
}
