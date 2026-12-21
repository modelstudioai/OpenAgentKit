/** 通知变体：error 接口报错（红圈 X）、success 动作完成（绿圈对勾）；其他变体等出现再扩。 */
export type ToastVariant = "error" | "success";

export interface ToastInput {
	/** 默认 error。 */
	variant?: ToastVariant;
	title: string;
	description?: string;
	/** 自动关闭毫秒数；0 表示常驻直到手动关闭。缺省 5000，对齐 bailian-web notification 时长。 */
	duration?: number;
}

export interface ToastItem {
	id: string;
	variant: ToastVariant;
	title: string;
	description?: string;
}

export const TOAST_DEFAULT_DURATION_MS = 5000;

export interface ToastStore {
	/** 追加一条通知并返回 id；duration 到点后自动 dismiss（0 不自动关）。 */
	push: (input: ToastInput) => string;
	dismiss: (id: string) => void;
	subscribe: (listener: () => void) => () => void;
	getSnapshot: () => ToastItem[];
}

/** 框架无关的 toast 时序（追加/自动到期/订阅）；Vue 绑定见 use-toasts.ts，展示见 index.vue。 */
export function createToastStore(): ToastStore {
	let seq = 0;
	let items: ToastItem[] = [];
	const listeners = new Set<() => void>();
	const emit = () => {
		for (const listener of listeners) listener();
	};
	function dismiss(id: string) {
		if (!items.some((item) => item.id === id)) return;
		items = items.filter((item) => item.id !== id);
		emit();
	}
	function push(input: ToastInput): string {
		seq += 1;
		const id = `toast-${seq}`;
		items = [
			...items,
			{
				id,
				variant: input.variant ?? "error",
				title: input.title,
				...(input.description ? { description: input.description } : {}),
			},
		];
		emit();
		const duration = input.duration ?? TOAST_DEFAULT_DURATION_MS;
		if (duration > 0) setTimeout(() => dismiss(id), duration);
		return id;
	}
	function subscribe(listener: () => void): () => void {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	}
	function getSnapshot(): ToastItem[] {
		return items;
	}
	return { push, dismiss, subscribe, getSnapshot };
}
