import { useRef, useSyncExternalStore } from "react";
import {
	createNotificationStore,
	type NotificationInput,
	type NotificationItem,
	type NotificationStore,
} from "./store.ts";

/** 受控通知时序的 React 绑定：展示交给 <NotificationViewport>，push/dismiss 由调用方在错误处理处触发。 */
export function useNotifications(): {
	notifications: NotificationItem[];
	push: (input: NotificationInput) => string;
	dismiss: (id: string) => void;
} {
	const store = useRef<NotificationStore | null>(null);
	if (!store.current) store.current = createNotificationStore();
	const notifications = useSyncExternalStore(
		store.current.subscribe,
		store.current.getSnapshot,
		store.current.getSnapshot,
	);
	return { notifications, push: store.current.push, dismiss: store.current.dismiss };
}
