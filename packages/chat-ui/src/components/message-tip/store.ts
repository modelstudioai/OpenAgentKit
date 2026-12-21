import type { ReactNode } from "react";

export type MessageType = "success" | "error";

export interface MessageInput {
	/** 主文案（单行 14px，设计稿 Solution 240-23451）。 */
	title: ReactNode;
	/** 标题右侧的内联内容，可插入任意组件（设计稿 240-23452 的「去查看」小按钮就是这里）。 */
	children?: ReactNode;
	/** 卡片右侧操作区，可插入任意组件（设计稿 240-23452 的「撤销」按钮）。 */
	actions?: ReactNode;
	/** 次要说明（可选，一行弱化文案）。 */
	description?: ReactNode;
	/** 是否显示右上角关闭钮：设计稿 240-23451 无 Close，240-23452 有，按场景传。 */
	closable?: boolean;
	/** 自动关闭毫秒数；0 表示常驻直到手动关闭。缺省 3000。 */
	duration?: number;
}

export interface MessageItem extends MessageInput {
	id: string;
	type: MessageType;
}

export const MESSAGE_DEFAULT_DURATION_MS = 3000;

export interface MessageStore {
	push: (type: MessageType, input: MessageInput) => string;
	dismiss: (id: string) => void;
	subscribe: (listener: () => void) => () => void;
	getSnapshot: () => MessageItem[];
}

/** 框架无关的轻提示时序（追加/自动到期/订阅）；展示见 index.tsx 的 <MessageViewport>。 */
export function createMessageStore(): MessageStore {
	let seq = 0;
	let items: MessageItem[] = [];
	const listeners = new Set<() => void>();
	const emit = () => {
		for (const listener of listeners) listener();
	};
	function dismiss(id: string) {
		if (!items.some((item) => item.id === id)) return;
		items = items.filter((item) => item.id !== id);
		emit();
	}
	function push(type: MessageType, input: MessageInput): string {
		seq += 1;
		const id = `message-${seq}`;
		items = [...items, { ...input, id, type }];
		emit();
		const duration = input.duration ?? MESSAGE_DEFAULT_DURATION_MS;
		if (duration > 0) setTimeout(() => dismiss(id), duration);
		return id;
	}
	function subscribe(listener: () => void): () => void {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	}
	function getSnapshot(): MessageItem[] {
		return items;
	}
	return { push, dismiss, subscribe, getSnapshot };
}

/** 全局单例 store：展示出口见 index.tsx 的 <MessageViewport>（应用挂载或首次调用自动挂载）。 */
export const messageStore = createMessageStore();
