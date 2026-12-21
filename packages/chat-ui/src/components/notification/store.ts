/** 通知（Notification）变体：错误提示卡片，红色圆圈 X + 关闭钮。成功/轻提示走 message。 */
export type NotificationVariant = "error";

export interface NotificationInput {
	variant?: NotificationVariant;
	title: string;
	description?: string;
	/** 自动关闭毫秒数；0 表示常驻直到手动关闭。缺省 5000，对齐 bailian-web notification 时长。 */
	duration?: number;
}

export interface NotificationItem {
	id: string;
	variant: NotificationVariant;
	title: string;
	description?: string;
}

export const NOTIFICATION_DEFAULT_DURATION_MS = 5000;

export interface NotificationStore {
	/** 追加一条通知并返回 id；duration 到点后自动 dismiss（0 不自动关）。 */
	push: (input: NotificationInput) => string;
	dismiss: (id: string) => void;
	subscribe: (listener: () => void) => () => void;
	getSnapshot: () => NotificationItem[];
}

/** 框架无关的通知时序（追加/自动到期/订阅）；React 绑定见 use-notifications.ts，展示见 index.tsx。 */
export function createNotificationStore(): NotificationStore {
	let seq = 0;
	let items: NotificationItem[] = [];
	const listeners = new Set<() => void>();
	const emit = () => {
		for (const listener of listeners) listener();
	};
	function dismiss(id: string) {
		if (!items.some((item) => item.id === id)) return;
		items = items.filter((item) => item.id !== id);
		emit();
	}
	function push(input: NotificationInput): string {
		seq += 1;
		const id = `notification-${seq}`;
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
		const duration = input.duration ?? NOTIFICATION_DEFAULT_DURATION_MS;
		if (duration > 0) setTimeout(() => dismiss(id), duration);
		return id;
	}
	function subscribe(listener: () => void): () => void {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	}
	function getSnapshot(): NotificationItem[] {
		return items;
	}
	return { push, dismiss, subscribe, getSnapshot };
}
