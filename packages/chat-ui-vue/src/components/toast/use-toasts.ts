import { onScopeDispose, type ShallowRef, shallowRef } from "vue";
import { createToastStore, type ToastInput, type ToastItem, type ToastStore } from "./store.ts";

/** 受控 toast 时序的 Vue 绑定：展示交给 <ToastViewport>，push/dismiss 由调用方在错误处理处触发。 */
export function useToasts(): {
	toasts: ShallowRef<ToastItem[]>;
	push: (input: ToastInput) => string;
	dismiss: (id: string) => void;
} {
	const store: ToastStore = createToastStore();
	const toasts = shallowRef(store.getSnapshot());
	const unsubscribe = store.subscribe(() => {
		toasts.value = store.getSnapshot();
	});
	onScopeDispose(unsubscribe);
	return { toasts, push: store.push, dismiss: store.dismiss };
}
