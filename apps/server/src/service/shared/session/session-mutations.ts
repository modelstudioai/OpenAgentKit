import { KitError } from "@openagentkit/sdk/protocol";

/** 删除先关入口，再等待已受理的写入退出。不能只禁用浏览器按钮。 */
export class SessionMutations {
	private readonly checking = new Set<string>();
	private readonly deleting;
	private readonly pending;
	private readonly isBlocked: (sessionId: string) => Promise<boolean>;

	constructor(isBlocked: (sessionId: string) => Promise<boolean>) {
		this.isBlocked = isBlocked;
		this.deleting = new Set<string>();
		this.pending = new Map<string, Set<Promise<unknown>>>();
	}

	// 自动中断不能排在其他写入之后沿用旧待办，也不能在最后核对时放入下一轮。
	async run<T>(sessionId: string, task: () => Promise<T>, mode?: "ifIdle"): Promise<T> {
		if (this.checking.has(sessionId) || (mode === "ifIdle" && this.pending.has(sessionId)))
			throw new KitError("conflict", "会话写入或设备待办核对正在进行，请稍后重试", { retryable: true });
		if (this.deleting.has(sessionId))
			throw new KitError("conflict", "会话正在删除或删除结果待确认，请先重试删除", { retryable: true });
		if (mode === "ifIdle") this.checking.add(sessionId);
		const tasks = this.pending.get(sessionId) ?? new Set<Promise<unknown>>();
		this.pending.set(sessionId, tasks);
		// task 延迟一个微任务，确保在任何异步写入启动前已登记。
		const promise = Promise.resolve().then(async () => {
			if (await this.isBlocked(sessionId))
				throw new KitError("conflict", "会话正在删除或删除结果待确认，请先重试删除", { retryable: true });
			return task();
		});
		tasks.add(promise);
		try {
			return await promise;
		} finally {
			if (mode === "ifIdle") this.checking.delete(sessionId);
			tasks.delete(promise);
			if (!tasks.size) this.pending.delete(sessionId);
		}
	}

	async exclusive<T>(sessionId: string, task: (drain: Promise<unknown>) => Promise<T>): Promise<T> {
		if (this.checking.has(sessionId))
			throw new KitError("conflict", "正在核对设备待办，请稍后重试", { retryable: true });
		if (this.deleting.has(sessionId))
			throw new KitError("conflict", "会话删除正在处理中，请稍后重试", { retryable: true });
		this.deleting.add(sessionId);
		try {
			return await task(Promise.allSettled([...(this.pending.get(sessionId) ?? [])]));
		} finally {
			this.deleting.delete(sessionId);
		}
	}
}
